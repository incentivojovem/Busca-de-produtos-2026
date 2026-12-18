import { DataRow, RecordCategory, UserAccessMode } from '../types';

/**
 * Sistema central de cache inteligente (Memória + In-Flight Coalescing + localStorage + IndexedDB)
 * Reduz consultas repetidas ao Firestore e à API mantendo consistência em gravações e trocas de sessão.
 */

interface MemoryEntry<T> {
  value: T;
  expiresAt: number;
}

const memoryCache = new Map<string, MemoryEntry<any>>();
const inFlightMap = new Map<string, Promise<any>>();

export const CACHE_TTL = {
  CATALOG_META_CHECK_MS: 5 * 60 * 1000, // 5 min antes de rechecar spreadsheetSyncMetadata (apenas 2 leituras)
  USER_SESSION_MS: 15 * 60 * 1000, // 15 min para sessão de usuário já autorizada
  SUPPORT_INBOX_MS: 2 * 60 * 1000, // 2 min para caixa de suporte ADM
  ORDER_CONTROL_MS: 20 * 1000, // 20 s para lista ativa de Controle de Pedidos
  ORDER_HISTORY_MS: 5 * 60 * 1000, // 5 min para histórico de pedidos
  ORDER_SEPARATORS_MS: 5 * 60 * 1000, // 5 min para separadores salvos
  EMAIL_LOOKUP_MS: 2 * 60 * 1000 // 2 min para verificação de e-mail na recuperação de senha
};

export function memGet<T>(key: string): T | null {
  const entry = memoryCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    memoryCache.delete(key);
    return null;
  }
  return entry.value as T;
}

export function memSet<T>(key: string, value: T, ttlMs: number): void {
  memoryCache.set(key, {
    value,
    expiresAt: Date.now() + ttlMs
  });
}

export function memDelete(key: string): void {
  memoryCache.delete(key);
}

export function memClearPrefix(prefix: string): void {
  for (const key of memoryCache.keys()) {
    if (key.startsWith(prefix)) {
      memoryCache.delete(key);
    }
  }
}

/**
 * Deduplica chamadas concorrentes com a mesma chave (coalescing de requisições em andamento).
 */
export function withInFlight<T>(key: string, factory: () => Promise<T>): Promise<T> {
  const existing = inFlightMap.get(key);
  if (existing) {
    return existing as Promise<T>;
  }
  const promise = factory().finally(() => {
    if (inFlightMap.get(key) === promise) {
      inFlightMap.delete(key);
    }
  });
  inFlightMap.set(key, promise);
  return promise;
}

export function lsGet<T>(key: string): T | null {
  try {
    const raw = localStorage.getItem(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { value: T; expiresAt?: number };
    if (parsed && typeof parsed === 'object' && 'value' in parsed) {
      if (parsed.expiresAt && parsed.expiresAt <= Date.now()) {
        localStorage.removeItem(key);
        return null;
      }
      return parsed.value;
    }
    return null;
  } catch {
    return null;
  }
}

export function lsSet<T>(key: string, value: T, ttlMs?: number): void {
  try {
    const payload = ttlMs
      ? { value, expiresAt: Date.now() + ttlMs }
      : { value };
    localStorage.setItem(key, JSON.stringify(payload));
  } catch {
    // ignore storage quota errors
  }
}

export function lsDelete(key: string): void {
  try {
    localStorage.removeItem(key);
  } catch {
    // ignore
  }
}

// -------------------------------------------------------------
// IndexedDB para bases grandes (produtos e clientes sem limite de 5MB)
// -------------------------------------------------------------
const IDB_NAME = 'sf_smart_cache_v1';
const IDB_STORE = 'kv';
const IDB_VERSION = 1;

let idbPromise: Promise<IDBDatabase | null> | null = null;

function openCacheDb(): Promise<IDBDatabase | null> {
  if (typeof indexedDB === 'undefined') return Promise.resolve(null);
  if (idbPromise) return idbPromise;

  idbPromise = new Promise<IDBDatabase | null>(resolve => {
    try {
      const req = indexedDB.open(IDB_NAME, IDB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains(IDB_STORE)) {
          db.createObjectStore(IDB_STORE);
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });

  return idbPromise;
}

export async function idbGet<T>(key: string): Promise<T | null> {
  const db = await openCacheDb();
  if (!db) return null;
  return new Promise<T | null>(resolve => {
    try {
      const tx = db.transaction(IDB_STORE, 'readonly');
      const store = tx.objectStore(IDB_STORE);
      const req = store.get(key);
      req.onsuccess = () => resolve((req.result as T) ?? null);
      req.onerror = () => resolve(null);
    } catch {
      resolve(null);
    }
  });
}

export async function idbSet<T>(key: string, value: T): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;
  return new Promise<void>(resolve => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      store.put(value, key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

export async function idbDelete(key: string): Promise<void> {
  const db = await openCacheDb();
  if (!db) return;
  return new Promise<void>(resolve => {
    try {
      const tx = db.transaction(IDB_STORE, 'readwrite');
      const store = tx.objectStore(IDB_STORE);
      store.delete(key);
      tx.oncomplete = () => resolve();
      tx.onerror = () => resolve();
    } catch {
      resolve();
    }
  });
}

// -------------------------------------------------------------
// Cache de Catálogo (produtos / clientes) versionado por metadata
// -------------------------------------------------------------
export interface CatalogCacheRecord {
  rows: DataRow[];
  headers: string[];
  signature: string;
  cachedAt: number;
  lastMetaCheckAt: number;
}

function catalogIdbKey(cat: RecordCategory): string {
  return `catalog_${cat}_v1`;
}

function catalogMetaCheckLsKey(cat: RecordCategory): string {
  return `sf_catalog_meta_check_${cat}_v1`;
}

function serializeTimestampLike(val: any): string {
  if (!val) return '';
  if (typeof val === 'string' || typeof val === 'number') return String(val);
  if (typeof val.toMillis === 'function') {
    try {
      return String(val.toMillis());
    } catch {
      return '';
    }
  }
  if (typeof val.seconds === 'number') {
    return `${val.seconds}_${val.nanoseconds || 0}`;
  }
  return '';
}

export function buildMetadataSignature(meta: Record<string, any> | null | undefined): string {
  if (!meta) return 'none';
  const lastSynced = serializeTimestampLike(meta.lastSyncedAt);
  const lastUpdated = serializeTimestampLike(meta.lastUpdatedAt);
  const totalRows = meta.totalRows !== undefined ? String(meta.totalRows) : '';
  const headers = Array.isArray(meta.headers) ? meta.headers.join('|') : '';
  return `${lastSynced}::${lastUpdated}::${totalRows}::${headers}`;
}

export async function readCatalogCache(cat: RecordCategory): Promise<CatalogCacheRecord | null> {
  const mem = memGet<CatalogCacheRecord>(catalogIdbKey(cat));
  if (mem && Array.isArray(mem.rows) && mem.rows.length > 0) return mem;

  const stored = await idbGet<CatalogCacheRecord>(catalogIdbKey(cat));
  if (stored && Array.isArray(stored.rows) && stored.rows.length > 0) {
    memSet(catalogIdbKey(cat), stored, 60 * 60 * 1000);
    return stored;
  }
  return null;
}

export async function writeCatalogCache(
  cat: RecordCategory,
  rows: DataRow[],
  headers: string[],
  signature: string
): Promise<void> {
  const now = Date.now();
  const record: CatalogCacheRecord = {
    rows,
    headers,
    signature,
    cachedAt: now,
    lastMetaCheckAt: now
  };
  memSet(catalogIdbKey(cat), record, 60 * 60 * 1000);
  lsSet(catalogMetaCheckLsKey(cat), now, CACHE_TTL.CATALOG_META_CHECK_MS);
  await idbSet(catalogIdbKey(cat), record);
}

export function isCatalogMetaCheckFresh(cat: RecordCategory): boolean {
  const lastCheck = lsGet<number>(catalogMetaCheckLsKey(cat));
  if (!lastCheck) return false;
  return Date.now() - lastCheck < CACHE_TTL.CATALOG_META_CHECK_MS;
}

export async function touchCatalogMetaCheck(cat: RecordCategory): Promise<void> {
  const now = Date.now();
  lsSet(catalogMetaCheckLsKey(cat), now, CACHE_TTL.CATALOG_META_CHECK_MS);
  const existing = memGet<CatalogCacheRecord>(catalogIdbKey(cat)) || (await idbGet<CatalogCacheRecord>(catalogIdbKey(cat)));
  if (existing) {
    const updated: CatalogCacheRecord = { ...existing, lastMetaCheckAt: now };
    memSet(catalogIdbKey(cat), updated, 60 * 60 * 1000);
    await idbSet(catalogIdbKey(cat), updated);
  }
}

export async function upsertCatalogCacheRow(
  cat: RecordCategory,
  savedRow: DataRow,
  nextHeaders?: string[]
): Promise<void> {
  const existing = await readCatalogCache(cat);
  if (!existing) return;
  const idx = existing.rows.findIndex(r => String(r._docId) === String(savedRow._docId));
  const nextRows =
    idx >= 0
      ? existing.rows.map((r, i) => (i === idx ? savedRow : r))
      : [...existing.rows, savedRow];
  const headers = nextHeaders && nextHeaders.length > 0 ? nextHeaders : existing.headers;
  // Mantém assinatura vazia/atualizada para evitar download completo desnecessário logo após salvar manualmente
  const updated: CatalogCacheRecord = {
    rows: nextRows,
    headers,
    signature: existing.signature,
    cachedAt: Date.now(),
    lastMetaCheckAt: Date.now()
  };
  memSet(catalogIdbKey(cat), updated, 60 * 60 * 1000);
  lsSet(catalogMetaCheckLsKey(cat), Date.now(), CACHE_TTL.CATALOG_META_CHECK_MS);
  await idbSet(catalogIdbKey(cat), updated);
}

export async function removeCatalogCacheRow(cat: RecordCategory, docId: string): Promise<void> {
  const existing = await readCatalogCache(cat);
  if (!existing) return;
  const nextRows = existing.rows.filter(r => String(r._docId) !== String(docId));
  const updated: CatalogCacheRecord = {
    ...existing,
    rows: nextRows,
    cachedAt: Date.now(),
    lastMetaCheckAt: Date.now()
  };
  memSet(catalogIdbKey(cat), updated, 60 * 60 * 1000);
  lsSet(catalogMetaCheckLsKey(cat), Date.now(), CACHE_TTL.CATALOG_META_CHECK_MS);
  await idbSet(catalogIdbKey(cat), updated);
}

// -------------------------------------------------------------
// Cache de Sessão de Usuário (evita até 8 queries na coleção `users` por F5)
// -------------------------------------------------------------
export interface CachedUserSession {
  uid: string;
  email: string;
  nome?: string;
  status: string;
  isAdmin: boolean;
  accessMode: UserAccessMode;
  docId?: string;
  cachedAt: number;
}

function userSessionLsKey(uid: string): string {
  return `sf_user_session_v1_${uid}`;
}

function userDocIdLsKey(uid: string): string {
  return `sf_user_docid_v1_${uid}`;
}

export function readCachedUserSession(uid: string): CachedUserSession | null {
  if (!uid) return null;
  return lsGet<CachedUserSession>(userSessionLsKey(uid));
}

export function writeCachedUserSession(session: CachedUserSession): void {
  if (!session.uid) return;
  lsSet(userSessionLsKey(session.uid), session, CACHE_TTL.USER_SESSION_MS);
  if (session.docId) {
    lsSet(userDocIdLsKey(session.uid), session.docId, 7 * 24 * 60 * 60 * 1000);
  }
}

export function readKnownUserDocId(uid: string): string | null {
  if (!uid) return null;
  return lsGet<string>(userDocIdLsKey(uid));
}

export function clearCachedUserSession(uid?: string): void {
  if (uid) {
    lsDelete(userSessionLsKey(uid));
    memDelete(`user_session_${uid}`);
  } else {
    try {
      const keysToRemove: string[] = [];
      for (let i = 0; i < localStorage.length; i++) {
        const k = localStorage.key(i);
        if (k && k.startsWith('sf_user_session_v1_')) {
          keysToRemove.push(k);
        }
      }
      keysToRemove.forEach(k => localStorage.removeItem(k));
    } catch {
      // ignore
    }
  }
}

// -------------------------------------------------------------
// Chaves compartilhadas de Suporte e Recuperação de E-mail
// -------------------------------------------------------------
export const SUPPORT_INBOX_CACHE_KEY = 'support_inbox_admin_v1';
export const EMAIL_LOOKUP_CACHE_PREFIX = 'email_lookup_v1_';

export function clearSupportInboxCache(): void {
  memDelete(SUPPORT_INBOX_CACHE_KEY);
}
