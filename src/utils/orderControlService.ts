import {
  doc,
  getDoc,
  setDoc,
  updateDoc,
  getDocs,
  deleteDoc,
  collection,
  query,
  where,
  orderBy,
  limit,
  onSnapshot,
  serverTimestamp
} from 'firebase/firestore';
import { auth, db } from '../firebase';
import { tryProxyFetch, shouldTryBackendProxy } from './apiClient';
import {
  DailyOrderControlData,
  DailyOrderHistoryRecord,
  DailyOrderRow,
  OrderSeparatorRequest,
  OrderSeparatorRequestStatus,
  OrderShortageNote,
  ORDER_SHORTAGE_NOTE_MAX_LENGTH
} from '../types';
import { CACHE_TTL, memGet, memSet, memDelete, withInFlight } from './smartCache';

const CURRENT_DOC_COLLECTION = 'orderControlDaily';
const CURRENT_DOC_ID = 'current';
const SEPARATORS_DOC_ID = 'separators';
const HISTORY_COLLECTION = 'orderControlHistory';
const REQUESTS_COLLECTION = 'orderControlRequests';
const SHORTAGE_NOTES_COLLECTION = 'orderControlNotes';
const LOCAL_CACHE_KEY = 'sf_order_control_current_v1';
const LOCAL_HISTORY_KEY = 'sf_order_control_history_v1';
const LOCAL_SEPARATORS_KEY = 'sf_order_control_separators_v1';
const LOCAL_REQUESTS_KEY = 'sf_order_control_requests_v1';
const LOCAL_SHORTAGE_NOTES_KEY = 'sf_order_control_shortage_notes_v1';
const MEM_ORDER_CURRENT_KEY = 'order_control_current_v1';
const MEM_ORDER_HISTORY_KEY = 'order_control_history_v1';
const MEM_ORDER_SEPARATORS_KEY = 'order_control_separators_v1';
const MEM_ORDER_REQUESTS_KEY = 'order_control_requests_v1';
const MEM_ORDER_SHORTAGE_NOTES_KEY = 'order_control_shortage_notes_v1';
const BROADCAST_CHANNEL_NAME = 'sf_order_control_sync_v1';

export type OrderControlPatchOp =
  | {
      type: 'row';
      index: number;
      fields: Partial<Pick<DailyOrderRow, 'cliente' | 'separador' | 'obs' | 'prioridade'>>;
    }
  | { type: 'clear_row'; index: number }
  | { type: 'nota'; notaAnterior: string };

export type OrderControlPatch =
  | OrderControlPatchOp
  | { type: 'batch'; ops: OrderControlPatchOp[] };

function notifyOrderControlBroadcast(payload: {
  data?: DailyOrderControlData;
  separators?: string[];
  requests?: OrderSeparatorRequest[];
  shortageNotes?: OrderShortageNote[];
  rolledOverFrom?: string | null;
}): void {
  if (typeof window === 'undefined' || typeof BroadcastChannel === 'undefined') return;
  try {
    const channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
    channel.postMessage(payload);
    channel.close();
  } catch {
    // ignore BroadcastChannel errors
  }
}

export function applyOrderControlPatch(
  base: DailyOrderControlData,
  patch: OrderControlPatch
): DailyOrderControlData {
  const nextRows = base.rows.map(r => ({ ...r }));
  let nextNota = base.notaAnterior;
  const ops: OrderControlPatchOp[] = patch.type === 'batch' ? patch.ops : [patch];

  for (const op of ops) {
    if (op.type === 'row' && op.index >= 0 && op.index < nextRows.length) {
      const target = { ...nextRows[op.index] };
      if ('cliente' in op.fields) {
        target.cliente = String(op.fields.cliente ?? '').slice(0, 140).toUpperCase();
      }
      if ('separador' in op.fields) {
        target.separador = String(op.fields.separador ?? '').slice(0, 80).toUpperCase();
      }
      if ('obs' in op.fields) {
        target.obs = String(op.fields.obs ?? '').slice(0, 120).toUpperCase();
      }
      if ('prioridade' in op.fields) {
        target.prioridade = Boolean(op.fields.prioridade);
      }
      nextRows[op.index] = target;
    } else if (op.type === 'clear_row' && op.index >= 0 && op.index < nextRows.length) {
      nextRows[op.index] = {
        pedido: op.index + 1,
        cliente: '',
        separador: '',
        obs: '',
        prioridade: false
      };
    } else if (op.type === 'nota') {
      nextNota = String(op.notaAnterior ?? '').slice(0, 120).toUpperCase();
    }
  }

  return {
    ...base,
    notaAnterior: nextNota,
    rows: nextRows
  };
}

export function getSaoPauloDateKey(date = new Date()): string {
  try {
    const parts = new Intl.DateTimeFormat('en-CA', {
      timeZone: 'America/Sao_Paulo',
      year: 'numeric',
      month: '2-digit',
      day: '2-digit'
    }).formatToParts(date);
    const y = parts.find(p => p.type === 'year')?.value;
    const m = parts.find(p => p.type === 'month')?.value;
    const d = parts.find(p => p.type === 'day')?.value;
    if (y && m && d) return `${y}-${m}-${d}`;
  } catch {
    // fallback to local calendar date
  }
  const y = date.getFullYear();
  const m = String(date.getMonth() + 1).padStart(2, '0');
  const d = String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function formatPtBrDateFromKey(dateKey: string): string {
  const [y, m, d] = String(dateKey || '').split('-');
  if (!y || !m || !d) return dateKey;
  return `${d}/${m}/${y}`;
}

export function createEmptyDailyOrderRows(count = 60): DailyOrderRow[] {
  return Array.from({ length: count }, (_, idx) => ({
    pedido: idx + 1,
    cliente: '',
    separador: '',
    obs: ''
  }));
}

export function createBlankDailyOrderData(dateKey = getSaoPauloDateKey()): DailyOrderControlData {
  return {
    dateKey,
    dateLabel: formatPtBrDateFromKey(dateKey),
    notaAnterior: '',
    rows: createEmptyDailyOrderRows(60),
    updatedAt: new Date().toISOString()
  };
}

export function normalizeDailyOrderRows(rawRows: unknown): DailyOrderRow[] {
  const empty = createEmptyDailyOrderRows(60);
  if (!Array.isArray(rawRows)) return empty;
  return empty.map((_, idx) => {
    const item = (rawRows[idx] || {}) as Partial<DailyOrderRow>;
    return {
      pedido: idx + 1,
      cliente: String(item.cliente ?? '').slice(0, 140).toUpperCase(),
      separador: String(item.separador ?? '').slice(0, 80).toUpperCase(),
      obs: String(item.obs ?? '').slice(0, 120).toUpperCase(),
      prioridade: Boolean(item.prioridade)
    };
  });
}

export function hasDailyOrderContent(data: Pick<DailyOrderControlData, 'notaAnterior' | 'rows'>): boolean {
  if (String(data.notaAnterior || '').trim() !== '') return true;
  return (
    Array.isArray(data.rows) &&
    data.rows.some(
      r =>
        r.cliente.trim() !== '' ||
        r.separador.trim() !== '' ||
        String(r.obs ?? '').trim() !== ''
    )
  );
}

export function countFilledDailyOrderRows(rows: DailyOrderRow[]): number {
  return rows.filter(
    r =>
      r.cliente.trim() !== '' ||
      r.separador.trim() !== '' ||
      String(r.obs ?? '').trim() !== ''
  ).length;
}

function saveLocalCurrent(data: DailyOrderControlData): void {
  try {
    localStorage.setItem(LOCAL_CACHE_KEY, JSON.stringify(data));
  } catch {
    // ignore storage errors
  }
}

function readLocalCurrent(): DailyOrderControlData | null {
  try {
    const raw = localStorage.getItem(LOCAL_CACHE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as DailyOrderControlData;
    if (!parsed?.dateKey) return null;
    return {
      dateKey: parsed.dateKey,
      dateLabel: parsed.dateLabel || formatPtBrDateFromKey(parsed.dateKey),
      notaAnterior: String(parsed.notaAnterior ?? ''),
      rows: normalizeDailyOrderRows(parsed.rows),
      updatedAt: String(parsed.updatedAt || new Date().toISOString()),
      updatedBy: parsed.updatedBy
    };
  } catch {
    return null;
  }
}

function saveLocalHistory(history: DailyOrderHistoryRecord[]): void {
  try {
    localStorage.setItem(LOCAL_HISTORY_KEY, JSON.stringify(history.slice(0, 60)));
  } catch {
    // ignore storage errors
  }
}

function readLocalHistory(): DailyOrderHistoryRecord[] {
  try {
    const raw = localStorage.getItem(LOCAL_HISTORY_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

export function normalizeSeparatorName(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .toUpperCase();
}

export function sanitizeSeparatorsList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    const clean = normalizeSeparatorName(item);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    result.push(clean);
    if (result.length >= 200) break;
  }
  return result.sort((a, b) => a.localeCompare(b, 'pt-BR'));
}

function saveLocalSeparators(list: string[]): void {
  try {
    localStorage.setItem(LOCAL_SEPARATORS_KEY, JSON.stringify(sanitizeSeparatorsList(list)));
  } catch {
    // ignore storage errors
  }
}

function readLocalSeparators(): string[] {
  try {
    const raw = localStorage.getItem(LOCAL_SEPARATORS_KEY);
    if (!raw) return [];
    return sanitizeSeparatorsList(JSON.parse(raw));
  } catch {
    return [];
  }
}

export function makeOrderRequestId(dateKey: string, pedido: number): string {
  return `${dateKey}_${pedido}`;
}

function timestampToIso(val: unknown): string {
  if (!val) return new Date().toISOString();
  if (typeof val === 'string') return val;
  if (typeof (val as { toDate?: () => Date })?.toDate === 'function') {
    try {
      return (val as { toDate: () => Date }).toDate().toISOString();
    } catch {
      return new Date().toISOString();
    }
  }
  if (val instanceof Date) return val.toISOString();
  return new Date().toISOString();
}

export function sanitizeOrderRequestsList(
  raw: unknown,
  currentDateKey = getSaoPauloDateKey()
): OrderSeparatorRequest[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, OrderSeparatorRequest>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<OrderSeparatorRequest>;
    const pedido = Number(obj.pedido);
    if (!Number.isInteger(pedido) || pedido < 1 || pedido > 60) continue;
    const dateKey =
      typeof obj.dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.dateKey)
        ? obj.dateKey
        : currentDateKey;
    if (dateKey !== currentDateKey) continue;
    const cliente = String(obj.cliente ?? '').slice(0, 140).toUpperCase().trim();
    const separador = normalizeSeparatorName(obj.separador);
    if (!cliente || !separador) continue;
    const statusRaw = String(obj.status ?? 'pendente');
    const status: OrderSeparatorRequestStatus =
      statusRaw === 'aceito' || statusRaw === 'recusado' || statusRaw === 'cancelado'
        ? statusRaw
        : 'pendente';
    const id = makeOrderRequestId(dateKey, pedido);
    byId.set(id, {
      id,
      dateKey,
      pedido,
      cliente,
      separador,
      status,
      requestedAt: timestampToIso(obj.requestedAt),
      updatedAt: timestampToIso(obj.updatedAt),
      ...(obj.resolvedAt ? { resolvedAt: timestampToIso(obj.resolvedAt) } : {}),
      ...(obj.resolvedBy ? { resolvedBy: String(obj.resolvedBy).slice(0, 160) } : {})
    });
  }
  return Array.from(byId.values()).sort((a, b) => a.pedido - b.pedido);
}

function saveLocalRequests(list: OrderSeparatorRequest[], dateKey = getSaoPauloDateKey()): void {
  try {
    localStorage.setItem(LOCAL_REQUESTS_KEY, JSON.stringify(sanitizeOrderRequestsList(list, dateKey)));
  } catch {
    // ignore storage errors
  }
}

function readLocalRequests(dateKey = getSaoPauloDateKey()): OrderSeparatorRequest[] {
  try {
    const raw = localStorage.getItem(LOCAL_REQUESTS_KEY);
    if (!raw) return [];
    return sanitizeOrderRequestsList(JSON.parse(raw), dateKey);
  } catch {
    return [];
  }
}

async function fetchFirestoreRequestsForDate(dateKey: string): Promise<OrderSeparatorRequest[]> {
  try {
    const q = query(
      collection(db, REQUESTS_COLLECTION),
      where('dateKey', '==', dateKey),
      limit(60)
    );
    const snap = await getDocs(q);
    return sanitizeOrderRequestsList(
      snap.docs.map(d => ({ ...d.data(), id: d.id })),
      dateKey
    );
  } catch {
    return [];
  }
}

async function clearStaleFirestoreRequestsIfAdmin(data: DailyOrderControlData): Promise<void> {
  if (!auth.currentUser) return;
  try {
    const reqs = await fetchFirestoreRequestsForDate(data.dateKey);
    const pendingToRemove = reqs.filter(r => {
      if (r.status !== 'pendente') return false;
      const row = data.rows[r.pedido - 1];
      return !row || !row.cliente.trim() || row.separador.trim() !== '';
    });
    for (const reqItem of pendingToRemove) {
      await deleteDoc(doc(db, REQUESTS_COLLECTION, reqItem.id)).catch(() => undefined);
    }
  } catch {
    // non-blocking
  }
}

export function sanitizeOrderShortageNotesList(
  raw: unknown,
  currentDateKey = getSaoPauloDateKey()
): OrderShortageNote[] {
  if (!Array.isArray(raw)) return [];
  const byId = new Map<string, OrderShortageNote>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<OrderShortageNote>;
    const pedido = Number(obj.pedido);
    if (!Number.isInteger(pedido) || pedido < 1 || pedido > 60) continue;
    const dateKey =
      typeof obj.dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.dateKey)
        ? obj.dateKey
        : currentDateKey;
    if (dateKey !== currentDateKey) continue;
    const cliente = String(obj.cliente ?? '').slice(0, 140).toUpperCase().trim();
    const note = String(obj.note ?? '').trim().slice(0, ORDER_SHORTAGE_NOTE_MAX_LENGTH);
    if (!cliente || !note) continue;
    const id = makeOrderRequestId(dateKey, pedido);
    byId.set(id, {
      id,
      dateKey,
      pedido,
      cliente,
      note,
      createdAt: timestampToIso(obj.createdAt),
      updatedAt: timestampToIso(obj.updatedAt)
    });
  }
  return Array.from(byId.values()).sort((a, b) => a.pedido - b.pedido);
}

function saveLocalShortageNotes(list: OrderShortageNote[], dateKey = getSaoPauloDateKey()): void {
  try {
    localStorage.setItem(
      LOCAL_SHORTAGE_NOTES_KEY,
      JSON.stringify(sanitizeOrderShortageNotesList(list, dateKey))
    );
  } catch {
    // ignore storage errors
  }
}

function readLocalShortageNotes(dateKey = getSaoPauloDateKey()): OrderShortageNote[] {
  try {
    const raw = localStorage.getItem(LOCAL_SHORTAGE_NOTES_KEY);
    if (!raw) return [];
    return sanitizeOrderShortageNotesList(JSON.parse(raw), dateKey);
  } catch {
    return [];
  }
}

async function fetchFirestoreShortageNotesForDate(dateKey: string): Promise<OrderShortageNote[]> {
  try {
    const q = query(
      collection(db, SHORTAGE_NOTES_COLLECTION),
      where('dateKey', '==', dateKey),
      limit(60)
    );
    const snap = await getDocs(q);
    return sanitizeOrderShortageNotesList(
      snap.docs.map(d => ({ ...d.data(), id: d.id })),
      dateKey
    );
  } catch {
    return [];
  }
}

async function clearStaleFirestoreShortageNotesIfAdmin(data: DailyOrderControlData): Promise<void> {
  if (!auth.currentUser) return;
  try {
    const notes = await fetchFirestoreShortageNotesForDate(data.dateKey);
    const toRemove = notes.filter(n => {
      const row = data.rows[n.pedido - 1];
      return !row || !row.cliente.trim();
    });
    for (const item of toRemove) {
      await deleteDoc(doc(db, SHORTAGE_NOTES_COLLECTION, item.id)).catch(() => undefined);
    }
  } catch {
    // non-blocking
  }
}

async function getIdTokenOrNull(): Promise<string | null> {
  try {
    if (!auth.currentUser) return null;
    return await auth.currentUser.getIdToken();
  } catch {
    return null;
  }
}

async function syncRolloverToFirestoreIfAdmin(
  isAdmin: boolean,
  todayKey: string
): Promise<string | null> {
  if (!isAdmin || !auth.currentUser) return null;
  try {
    const currentRef = doc(db, CURRENT_DOC_COLLECTION, CURRENT_DOC_ID);
    const snap = await getDoc(currentRef);
    if (!snap.exists()) return null;

    const fsData = snap.data() as Partial<DailyOrderControlData>;
    const fsDateKey = String(fsData?.dateKey || '').trim();
    if (!fsDateKey || fsDateKey === todayKey) return null;

    const oldRows = normalizeDailyOrderRows(fsData?.rows);
    const oldNota = String(fsData?.notaAnterior ?? '');
    if (hasDailyOrderContent({ notaAnterior: oldNota, rows: oldRows })) {
      const historyEntry: DailyOrderHistoryRecord = {
        id: fsDateKey,
        dateKey: fsDateKey,
        dateLabel: String(fsData?.dateLabel || formatPtBrDateFromKey(fsDateKey)),
        notaAnterior: oldNota,
        rows: oldRows,
        updatedAt: String(fsData?.updatedAt || new Date().toISOString()),
        ...(fsData?.updatedBy ? { updatedBy: String(fsData.updatedBy) } : {}),
        archivedAt: new Date().toISOString(),
        filledCount: countFilledDailyOrderRows(oldRows)
      };
      await setDoc(doc(db, HISTORY_COLLECTION, historyEntry.id), historyEntry, { merge: true });
    }

    const blank = createBlankDailyOrderData(todayKey);
    await setDoc(currentRef, {
      ...blank,
      updatedBy: 'auto-rollover-00h'
    });
    return fsDateKey;
  } catch {
    // Silent fallback if Firestore rules are not yet published for this collection
    return null;
  }
}

export async function fetchCurrentOrderControl(options?: {
  isAdmin?: boolean;
  forceRefresh?: boolean;
}): Promise<{
  data: DailyOrderControlData;
  rolledOverFrom: string | null;
  separators?: string[];
  requests?: OrderSeparatorRequest[];
  shortageNotes?: OrderShortageNote[];
}> {
  const todayKey = getSaoPauloDateKey();
  const forceRefresh = Boolean(options?.forceRefresh);

  if (!forceRefresh) {
    const cached = memGet<{
      data: DailyOrderControlData;
      rolledOverFrom: string | null;
      separators?: string[];
      requests?: OrderSeparatorRequest[];
      shortageNotes?: OrderShortageNote[];
    }>(MEM_ORDER_CURRENT_KEY);
    if (cached && cached.data?.dateKey === todayKey) {
      return cached;
    }
  }

  return withInFlight(
    `${MEM_ORDER_CURRENT_KEY}_${options?.isAdmin ? 'adm' : 'pub'}_${forceRefresh ? 'force' : 'smart'}`,
    async () => {
      let rolledOverFrom: string | null = null;

      // 1. Primary: Server API (handles atomic 00h rollover even without login)
      try {
        const res = await tryProxyFetch('/api/order-control', {
          method: 'GET',
          cache: 'no-store'
        });
        if (res?.ok) {
          const json = await res.json();
          if (json?.success && json?.data) {
            const normalized: DailyOrderControlData = {
              dateKey: String(json.data.dateKey || todayKey),
              dateLabel: String(json.data.dateLabel || formatPtBrDateFromKey(todayKey)),
              notaAnterior: String(json.data.notaAnterior ?? ''),
              rows: normalizeDailyOrderRows(json.data.rows),
              updatedAt: String(json.data.updatedAt || new Date().toISOString()),
              ...(json.data.updatedBy ? { updatedBy: String(json.data.updatedBy) } : {})
            };
            rolledOverFrom = json.rolledOverFrom || null;
            saveLocalCurrent(normalized);

            let separators: string[] | undefined;
            if (Array.isArray(json.separators)) {
              separators = sanitizeSeparatorsList(json.separators);
              saveLocalSeparators(separators);
              memSet(MEM_ORDER_SEPARATORS_KEY, separators, CACHE_TTL.ORDER_SEPARATORS_MS);
            }

            let requests: OrderSeparatorRequest[] | undefined;
            if (Array.isArray(json.requests)) {
              requests = sanitizeOrderRequestsList(json.requests, normalized.dateKey);
              saveLocalRequests(requests, normalized.dateKey);
              memSet(MEM_ORDER_REQUESTS_KEY, requests, CACHE_TTL.ORDER_CONTROL_MS);
            }

            let shortageNotes: OrderShortageNote[] | undefined;
            if (Array.isArray(json.shortageNotes)) {
              shortageNotes = sanitizeOrderShortageNotesList(json.shortageNotes, normalized.dateKey);
              saveLocalShortageNotes(shortageNotes, normalized.dateKey);
              memSet(MEM_ORDER_SHORTAGE_NOTES_KEY, shortageNotes, CACHE_TTL.ORDER_CONTROL_MS);
            }

            // Keep Firestore mirror synced on rollover when ADM opens/logs in
            if (rolledOverFrom) {
              const fsRolled = await syncRolloverToFirestoreIfAdmin(Boolean(options?.isAdmin), todayKey);
              if (!rolledOverFrom && fsRolled) rolledOverFrom = fsRolled;
            }

            const result = { data: normalized, rolledOverFrom, separators, requests, shortageNotes };
            memSet(MEM_ORDER_CURRENT_KEY, result, CACHE_TTL.ORDER_CONTROL_MS);
            return result;
          }
        }
      } catch {
        // Fall through to Firestore / localStorage fallback
      }

      // 2. Fallback: Firestore (if static deployment without Express backend)
      try {
        const fsRolled = await syncRolloverToFirestoreIfAdmin(Boolean(options?.isAdmin), todayKey);
        if (fsRolled) rolledOverFrom = fsRolled;

        const [snap, sepSnap, fsRequests, fsShortageNotes] = await Promise.all([
          getDoc(doc(db, CURRENT_DOC_COLLECTION, CURRENT_DOC_ID)),
          getDoc(doc(db, CURRENT_DOC_COLLECTION, SEPARATORS_DOC_ID)).catch(() => null),
          fetchFirestoreRequestsForDate(todayKey),
          fetchFirestoreShortageNotesForDate(todayKey)
        ]);

        let separators: string[] | undefined;
        if (sepSnap && sepSnap.exists()) {
          const rawSep = sepSnap.data() as { names?: unknown };
          separators = sanitizeSeparatorsList(rawSep?.names);
          saveLocalSeparators(separators);
          memSet(MEM_ORDER_SEPARATORS_KEY, separators, CACHE_TTL.ORDER_SEPARATORS_MS);
        }

        if (fsRequests.length > 0) {
          saveLocalRequests(fsRequests, todayKey);
          memSet(MEM_ORDER_REQUESTS_KEY, fsRequests, CACHE_TTL.ORDER_CONTROL_MS);
        }

        if (fsShortageNotes.length > 0) {
          saveLocalShortageNotes(fsShortageNotes, todayKey);
          memSet(MEM_ORDER_SHORTAGE_NOTES_KEY, fsShortageNotes, CACHE_TTL.ORDER_CONTROL_MS);
        }

        if (snap.exists()) {
          const raw = snap.data() as Partial<DailyOrderControlData>;
          const fsKey = String(raw?.dateKey || todayKey);
          if (fsKey === todayKey) {
            const data: DailyOrderControlData = {
              dateKey: fsKey,
              dateLabel: String(raw?.dateLabel || formatPtBrDateFromKey(fsKey)),
              notaAnterior: String(raw?.notaAnterior ?? ''),
              rows: normalizeDailyOrderRows(raw?.rows),
              updatedAt: String(raw?.updatedAt || new Date().toISOString()),
              ...(raw?.updatedBy ? { updatedBy: String(raw.updatedBy) } : {})
            };
            saveLocalCurrent(data);
            return {
              data,
              rolledOverFrom,
              separators,
              requests: fsRequests,
              shortageNotes: fsShortageNotes
            };
          } else {
            // Day changed on read-only static host
            const blank = createBlankDailyOrderData(todayKey);
            saveLocalCurrent(blank);
            saveLocalRequests([], todayKey);
            saveLocalShortageNotes([], todayKey);
            return { data: blank, rolledOverFrom: fsKey, separators, requests: [], shortageNotes: [] };
          }
        }
      } catch {
        // Fall through to local cache
      }

      // 3. Fallback: localStorage with rollover check
      const local = readLocalCurrent();
      const localSeps = readLocalSeparators();
      if (local) {
        if (local.dateKey !== todayKey) {
          if (hasDailyOrderContent(local)) {
            const hist = readLocalHistory();
            const entry: DailyOrderHistoryRecord = {
              ...local,
              id: local.dateKey,
              archivedAt: new Date().toISOString(),
              filledCount: countFilledDailyOrderRows(local.rows)
            };
            saveLocalHistory([entry, ...hist.filter(h => h.id !== entry.id)]);
          }
          const blank = createBlankDailyOrderData(todayKey);
          saveLocalCurrent(blank);
          saveLocalRequests([], todayKey);
          saveLocalShortageNotes([], todayKey);
          return {
            data: blank,
            rolledOverFrom: local.dateKey,
            separators: localSeps,
            requests: [],
            shortageNotes: []
          };
        }
        return {
          data: local,
          rolledOverFrom: null,
          separators: localSeps,
          requests: readLocalRequests(todayKey),
          shortageNotes: readLocalShortageNotes(todayKey)
        };
      }

      const fresh = createBlankDailyOrderData(todayKey);
      saveLocalCurrent(fresh);
      return {
        data: fresh,
        rolledOverFrom: null,
        separators: localSeps,
        requests: readLocalRequests(todayKey),
        shortageNotes: readLocalShortageNotes(todayKey)
      };
    }
  );
}

export async function saveCurrentOrderControl(payload: {
  dateKey: string;
  notaAnterior: string;
  rows: DailyOrderRow[];
  patch?: OrderControlPatch;
}): Promise<{ data: DailyOrderControlData; rolledOverFrom?: string | null; conflictRollover?: boolean }> {
  const token = await getIdTokenOrNull();
  if (!token) {
    throw new Error('Sessão administrativa necessária para salvar alterações.');
  }

  let serverSaved: DailyOrderControlData | null = null;

  try {
    const res = await tryProxyFetch('/api/order-control', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        dateKey: payload.dateKey,
        notaAnterior: payload.notaAnterior,
        rows: payload.rows,
        ...(payload.patch ? { patch: payload.patch } : {})
      })
    });

    if (res) {
      const json = await res.json().catch(() => ({}));
      if (res.status === 409 && json?.code === 'DAY_ROLLED_OVER' && json?.data) {
        const rolledData: DailyOrderControlData = {
          ...json.data,
          rows: normalizeDailyOrderRows(json.data.rows)
        };
        saveLocalCurrent(rolledData);
        notifyOrderControlBroadcast({
          data: rolledData,
          rolledOverFrom: json.rolledOverFrom || payload.dateKey
        });
        return {
          data: rolledData,
          rolledOverFrom: json.rolledOverFrom || payload.dateKey,
          conflictRollover: true
        };
      }

      if (!res.ok) {
        throw new Error(json?.error || 'Erro ao salvar Controle de Pedidos.');
      }

      if (json?.data) {
        serverSaved = {
          dateKey: String(json.data.dateKey),
          dateLabel: String(json.data.dateLabel),
          notaAnterior: String(json.data.notaAnterior ?? ''),
          rows: normalizeDailyOrderRows(json.data.rows),
          updatedAt: String(json.data.updatedAt || new Date().toISOString()),
          ...(json.data.updatedBy ? { updatedBy: String(json.data.updatedBy) } : {})
        };
        saveLocalCurrent(serverSaved);
      }
    }
  } catch (err: any) {
    // Only fall back to Firestore if server endpoint itself was unreachable (network error / 404 on static host)
    const msg = String(err?.message || '');
    if (msg.includes('administradores') || msg.includes('Sessão') || msg.includes('DAY_ROLLED_OVER')) {
      throw err;
    }
  }

  const todayKey = getSaoPauloDateKey();
  const updaterEmail = auth.currentUser?.email ? String(auth.currentUser.email) : '';
  let effectiveData: DailyOrderControlData;

  if (serverSaved) {
    effectiveData = serverSaved;
  } else if (payload.patch) {
    let baseData: DailyOrderControlData = {
      dateKey: todayKey,
      dateLabel: formatPtBrDateFromKey(todayKey),
      notaAnterior: String(payload.notaAnterior ?? '').toUpperCase(),
      rows: normalizeDailyOrderRows(payload.rows),
      updatedAt: new Date().toISOString(),
      ...(updaterEmail ? { updatedBy: updaterEmail } : {})
    };
    try {
      const snap = await getDoc(doc(db, CURRENT_DOC_COLLECTION, CURRENT_DOC_ID));
      if (snap.exists()) {
        const raw = snap.data() as Partial<DailyOrderControlData>;
        if (String(raw?.dateKey || '') === todayKey) {
          baseData = {
            dateKey: todayKey,
            dateLabel: String(raw?.dateLabel || formatPtBrDateFromKey(todayKey)),
            notaAnterior: String(raw?.notaAnterior ?? ''),
            rows: normalizeDailyOrderRows(raw?.rows),
            updatedAt: String(raw?.updatedAt || new Date().toISOString())
          };
        }
      }
    } catch {
      // fall back to payload base
    }
    const patched = applyOrderControlPatch(baseData, payload.patch);
    effectiveData = {
      ...patched,
      updatedAt: new Date().toISOString(),
      ...(updaterEmail ? { updatedBy: updaterEmail } : {})
    };
  } else {
    effectiveData = {
      dateKey: todayKey,
      dateLabel: formatPtBrDateFromKey(todayKey),
      notaAnterior: String(payload.notaAnterior ?? '').toUpperCase(),
      rows: normalizeDailyOrderRows(payload.rows),
      updatedAt: new Date().toISOString(),
      ...(updaterEmail ? { updatedBy: updaterEmail } : {})
    };
  }

  // Best-effort Firestore mirror (succeeds when updated firestore.rules are deployed)
  try {
    await setDoc(doc(db, CURRENT_DOC_COLLECTION, CURRENT_DOC_ID), effectiveData);
    await clearStaleFirestoreRequestsIfAdmin(effectiveData);
    await clearStaleFirestoreShortageNotesIfAdmin(effectiveData);
  } catch {
    // Non-blocking if firestore.rules hasn't been deployed yet on productsearch231
  }

  const nextLocalRequests = readLocalRequests(effectiveData.dateKey).filter(r => {
    if (r.status !== 'pendente') return true;
    const row = effectiveData.rows[r.pedido - 1];
    return Boolean(row && row.cliente.trim() && !row.separador.trim());
  });
  saveLocalRequests(nextLocalRequests, effectiveData.dateKey);
  memSet(MEM_ORDER_REQUESTS_KEY, nextLocalRequests, CACHE_TTL.ORDER_CONTROL_MS);

  const nextLocalShortageNotes = readLocalShortageNotes(effectiveData.dateKey).filter(n => {
    const row = effectiveData.rows[n.pedido - 1];
    return Boolean(row && row.cliente.trim());
  });
  saveLocalShortageNotes(nextLocalShortageNotes, effectiveData.dateKey);
  memSet(MEM_ORDER_SHORTAGE_NOTES_KEY, nextLocalShortageNotes, CACHE_TTL.ORDER_CONTROL_MS);

  saveLocalCurrent(effectiveData);
  memSet(
    MEM_ORDER_CURRENT_KEY,
    {
      data: effectiveData,
      rolledOverFrom: null,
      separators: memGet<string[]>(MEM_ORDER_SEPARATORS_KEY) ?? undefined,
      requests: nextLocalRequests,
      shortageNotes: nextLocalShortageNotes
    },
    CACHE_TTL.ORDER_CONTROL_MS
  );
  notifyOrderControlBroadcast({
    data: effectiveData,
    requests: nextLocalRequests,
    shortageNotes: nextLocalShortageNotes
  });
  return { data: effectiveData };
}

export async function archiveAndClearCurrentOrderControl(): Promise<{
  data: DailyOrderControlData;
  history: DailyOrderHistoryRecord[];
}> {
  const token = await getIdTokenOrNull();
  if (!token) {
    throw new Error('Sessão administrativa necessária.');
  }

  let serverResult: { data: DailyOrderControlData; history: DailyOrderHistoryRecord[] } | null = null;
  try {
    const res = await tryProxyFetch('/api/order-control/archive', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      }
    });
    if (res) {
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json?.error || 'Erro ao arquivar lista atual.');
      }
      if (json?.data) {
        serverResult = {
          data: {
            ...json.data,
            rows: normalizeDailyOrderRows(json.data.rows)
          },
          history: Array.isArray(json.history) ? json.history : []
        };
        saveLocalCurrent(serverResult.data);
        saveLocalHistory(serverResult.history);
        memDelete(MEM_ORDER_CURRENT_KEY);
        memSet(MEM_ORDER_HISTORY_KEY, serverResult.history, CACHE_TTL.ORDER_HISTORY_MS);
      }
    }
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg.includes('administradores') || msg.includes('Sessão')) {
      throw err;
    }
  }

  let archivedEntry: DailyOrderHistoryRecord | null = null;

  // Best-effort Firestore mirror
  try {
    const currentRef = doc(db, CURRENT_DOC_COLLECTION, CURRENT_DOC_ID);
    const snap = await getDoc(currentRef);
    if (snap.exists()) {
      const prev = snap.data() as DailyOrderControlData;
      const prevRows = normalizeDailyOrderRows(prev.rows);
      if (hasDailyOrderContent({ notaAnterior: prev.notaAnterior || '', rows: prevRows })) {
        const entryId = `${prev.dateKey}_${Date.now()}`;
        const entryUpdatedBy = prev.updatedBy || auth.currentUser?.email || '';
        const entry: DailyOrderHistoryRecord = {
          id: entryId,
          dateKey: prev.dateKey,
          dateLabel: prev.dateLabel || formatPtBrDateFromKey(prev.dateKey),
          notaAnterior: prev.notaAnterior || '',
          rows: prevRows,
          updatedAt: prev.updatedAt || new Date().toISOString(),
          ...(entryUpdatedBy ? { updatedBy: entryUpdatedBy } : {}),
          archivedAt: new Date().toISOString(),
          filledCount: countFilledDailyOrderRows(prevRows)
        };
        archivedEntry = entry;
        await setDoc(doc(db, HISTORY_COLLECTION, entryId), entry);
      }
    }
    const blank = createBlankDailyOrderData(getSaoPauloDateKey());
    await setDoc(currentRef, blank);
  } catch {
    // non-blocking
  }

  if (serverResult) {
    notifyOrderControlBroadcast({ data: serverResult.data });
    return serverResult;
  }

  if (!archivedEntry) {
    const localPrev = readLocalCurrent();
    if (localPrev && hasDailyOrderContent(localPrev)) {
      const entryId = `${localPrev.dateKey}_${Date.now()}`;
      const entryUpdatedBy = localPrev.updatedBy || auth.currentUser?.email || '';
      archivedEntry = {
        id: entryId,
        dateKey: localPrev.dateKey,
        dateLabel: localPrev.dateLabel || formatPtBrDateFromKey(localPrev.dateKey),
        notaAnterior: localPrev.notaAnterior || '',
        rows: normalizeDailyOrderRows(localPrev.rows),
        updatedAt: localPrev.updatedAt || new Date().toISOString(),
        ...(entryUpdatedBy ? { updatedBy: entryUpdatedBy } : {}),
        archivedAt: new Date().toISOString(),
        filledCount: countFilledDailyOrderRows(localPrev.rows)
      };
    }
  }

  const nextLocalHistory = archivedEntry
    ? [archivedEntry, ...readLocalHistory().filter(h => h.id !== archivedEntry!.id)]
    : readLocalHistory();
  saveLocalHistory(nextLocalHistory);

  const blank = createBlankDailyOrderData(getSaoPauloDateKey());
  saveLocalCurrent(blank);
  saveLocalRequests([], blank.dateKey);
  saveLocalShortageNotes([], blank.dateKey);
  memDelete(MEM_ORDER_CURRENT_KEY);
  memDelete(MEM_ORDER_HISTORY_KEY);
  memSet(MEM_ORDER_REQUESTS_KEY, [], CACHE_TTL.ORDER_CONTROL_MS);
  memSet(MEM_ORDER_SHORTAGE_NOTES_KEY, [], CACHE_TTL.ORDER_CONTROL_MS);
  notifyOrderControlBroadcast({ data: blank, requests: [], shortageNotes: [] });
  const mergedHistory = await fetchOrderControlHistory({ forceRefresh: true }).catch(() => nextLocalHistory);
  return { data: blank, history: mergedHistory };
}

export async function fetchOrderControlHistory(options?: {
  forceRefresh?: boolean;
}): Promise<DailyOrderHistoryRecord[]> {
  const forceRefresh = Boolean(options?.forceRefresh);
  if (!forceRefresh) {
    const cached = memGet<DailyOrderHistoryRecord[]>(MEM_ORDER_HISTORY_KEY);
    if (cached) return cached;
  }

  const token = await getIdTokenOrNull();
  if (!token) {
    throw new Error('Sessão administrativa necessária para consultar o histórico.');
  }

  return withInFlight(MEM_ORDER_HISTORY_KEY, async () => {
    const merged = new Map<string, DailyOrderHistoryRecord>();

    try {
      const res = await tryProxyFetch('/api/order-control/history', {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`
        },
        cache: 'no-store'
      });
      if (res?.ok) {
        const json = await res.json();
        if (Array.isArray(json?.history)) {
          json.history.forEach((item: DailyOrderHistoryRecord) => {
            merged.set(item.id, {
              ...item,
              rows: normalizeDailyOrderRows(item.rows)
            });
          });
        }
      }
    } catch {
      // ignore if static host
    }

    // Merge Firestore history only if API returned empty (cuts redundant Firestore reads)
    if (merged.size === 0 || forceRefresh) {
      try {
        const snap = await getDocs(
          query(collection(db, HISTORY_COLLECTION), orderBy('archivedAt', 'desc'), limit(90))
        );
        snap.docs.forEach(d => {
          const item = d.data() as DailyOrderHistoryRecord;
          const id = item.id || d.id;
          if (!merged.has(id)) {
            merged.set(id, {
              ...item,
              id,
              rows: normalizeDailyOrderRows(item.rows)
            });
          }
        });
      } catch {
        // non-blocking if rules aren't deployed yet
      }
    }

    if (merged.size === 0) {
      readLocalHistory().forEach(item => merged.set(item.id, item));
    }

    const list = Array.from(merged.values()).sort((a, b) =>
      String(b.archivedAt || b.dateKey).localeCompare(String(a.archivedAt || a.dateKey))
    );
    saveLocalHistory(list);
    memSet(MEM_ORDER_HISTORY_KEY, list, CACHE_TTL.ORDER_HISTORY_MS);
    return list;
  });
}

export async function updateOrderControlHistoryItem(payload: {
  id: string;
  notaAnterior: string;
  rows: DailyOrderRow[];
  fallbackRecord?: DailyOrderHistoryRecord;
}): Promise<{ item: DailyOrderHistoryRecord; history: DailyOrderHistoryRecord[] }> {
  const token = await getIdTokenOrNull();
  if (!token) {
    throw new Error('Sessão administrativa necessária para editar o histórico.');
  }

  const targetId = String(payload.id || '').trim();
  if (!targetId) {
    throw new Error('ID do registro inválido.');
  }

  const normalizedRows = normalizeDailyOrderRows(payload.rows);
  const normalizedNota = String(payload.notaAnterior ?? '').slice(0, 120).toUpperCase();
  const updaterEmail = auth.currentUser?.email ? String(auth.currentUser.email) : '';
  const nowIso = new Date().toISOString();

  let serverItem: DailyOrderHistoryRecord | null = null;
  let serverHistory: DailyOrderHistoryRecord[] | null = null;

  try {
    const res = await tryProxyFetch(`/api/order-control/history/${encodeURIComponent(targetId)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        notaAnterior: normalizedNota,
        rows: normalizedRows
      })
    });

    if (res) {
      const json = await res.json().catch(() => ({}));
      if (res.status === 401 || res.status === 403) {
        throw new Error(json?.error || 'Permissão administrativa necessária.');
      }
      if (res.ok && json?.item) {
        serverItem = {
          ...json.item,
          id: String(json.item.id || targetId),
          rows: normalizeDailyOrderRows(json.item.rows)
        };
        if (Array.isArray(json.history)) {
          serverHistory = json.history.map((h: DailyOrderHistoryRecord) => ({
            ...h,
            rows: normalizeDailyOrderRows(h.rows)
          }));
        }
      } else if (!res.ok && res.status !== 404) {
        throw new Error(json?.error || 'Erro ao atualizar registro do histórico.');
      }
    }
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (
      msg.includes('administradores') ||
      msg.includes('Permissão') ||
      msg.includes('Sessão') ||
      msg.includes('Erro ao atualizar')
    ) {
      throw err;
    }
  }

  const baseRecord =
    payload.fallbackRecord || readLocalHistory().find(h => h.id === targetId);
  const dateKey = String(baseRecord?.dateKey || targetId.split('_')[0] || getSaoPauloDateKey());

  const effectiveItem: DailyOrderHistoryRecord = serverItem || {
    ...(baseRecord || {
      id: targetId,
      dateKey,
      dateLabel: formatPtBrDateFromKey(dateKey),
      archivedAt: nowIso
    }),
    id: targetId,
    notaAnterior: normalizedNota,
    rows: normalizedRows,
    filledCount: countFilledDailyOrderRows(normalizedRows),
    updatedAt: nowIso,
    ...(updaterEmail ? { updatedBy: updaterEmail } : {})
  };

  // Best-effort Firestore mirror
  try {
    await setDoc(doc(db, HISTORY_COLLECTION, targetId), effectiveItem, { merge: true });
  } catch {
    // Non-blocking if firestore.rules hasn't been deployed yet
  }

  const nextHistory: DailyOrderHistoryRecord[] = (
    serverHistory ||
    readLocalHistory().map(h => (h.id === targetId ? effectiveItem : h))
  ).sort((a, b) =>
    String(b.archivedAt || b.dateKey).localeCompare(String(a.archivedAt || a.dateKey))
  );

  if (!nextHistory.some(h => h.id === targetId)) {
    nextHistory.unshift(effectiveItem);
  }

  saveLocalHistory(nextHistory);
  memSet(MEM_ORDER_HISTORY_KEY, nextHistory, CACHE_TTL.ORDER_HISTORY_MS);

  return { item: effectiveItem, history: nextHistory };
}

export async function deleteOrderControlHistoryItem(id: string): Promise<void> {
  const token = await getIdTokenOrNull();
  if (!token) {
    throw new Error('Sessão administrativa necessária.');
  }

  try {
    await tryProxyFetch(`/api/order-control/history/${encodeURIComponent(id)}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token}`
      }
    });
  } catch {
    // ignore if static host
  }

  try {
    await deleteDoc(doc(db, HISTORY_COLLECTION, id));
  } catch {
    // non-blocking
  }

  saveLocalHistory(readLocalHistory().filter(item => item.id !== id));
  memDelete(MEM_ORDER_HISTORY_KEY);
}

export async function registerClientInOrderControl(payload: {
  code?: string;
  name: string;
  separador?: string;
}): Promise<{
  data: DailyOrderControlData;
  assignedPedido: number;
  clienteText: string;
}> {
  const token = await getIdTokenOrNull();
  if (!token) {
    throw new Error('Sessão administrativa necessária para registrar pedidos.');
  }

  const cleanCode = String(payload.code ?? '').trim().toUpperCase();
  const cleanName = String(payload.name ?? '').trim().toUpperCase();
  const cleanSep = String(payload.separador ?? '').trim().toUpperCase();

  if (!cleanName) {
    throw new Error('Nome do cliente é obrigatório.');
  }

  const fallbackClienteText = (cleanCode ? `${cleanCode} - ${cleanName}` : cleanName).slice(0, 140);

  try {
    const res = await tryProxyFetch('/api/order-control/register', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        code: cleanCode,
        name: cleanName,
        separador: cleanSep
      })
    });

    if (res) {
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json?.error || 'Erro ao registrar cliente na lista.');
      }

      if (json?.data && typeof json?.assignedPedido === 'number') {
        const normalizedData: DailyOrderControlData = {
          dateKey: String(json.data.dateKey),
          dateLabel: String(json.data.dateLabel),
          notaAnterior: String(json.data.notaAnterior ?? ''),
          rows: normalizeDailyOrderRows(json.data.rows),
          updatedAt: String(json.data.updatedAt || new Date().toISOString()),
          ...(json.data.updatedBy ? { updatedBy: String(json.data.updatedBy) } : {})
        };

        try {
          await setDoc(doc(db, CURRENT_DOC_COLLECTION, CURRENT_DOC_ID), normalizedData);
        } catch {
          // non-blocking Firestore mirror
        }
        saveLocalCurrent(normalizedData);
        memSet(
          MEM_ORDER_CURRENT_KEY,
          {
            data: normalizedData,
            rolledOverFrom: null,
            separators: memGet<string[]>(MEM_ORDER_SEPARATORS_KEY) ?? undefined
          },
          CACHE_TTL.ORDER_CONTROL_MS
        );
        notifyOrderControlBroadcast({ data: normalizedData });

        return {
          data: normalizedData,
          assignedPedido: json.assignedPedido,
          clienteText: String(json.clienteText || fallbackClienteText)
        };
      }
    }
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (
      msg.includes('administradores') ||
      msg.includes('Sessão') ||
      msg.includes('60 linhas') ||
      msg.includes('obrigatório')
    ) {
      throw err;
    }
  }

  // Fallback for static deployment without Express backend
  const currentRes = await fetchCurrentOrderControl({ isAdmin: true });
  const currentData = currentRes.data;
  const slotIdx = currentData.rows.findIndex(
    r =>
      r.cliente.trim() === '' &&
      r.separador.trim() === '' &&
      String(r.obs ?? '').trim() === ''
  );

  if (slotIdx === -1) {
    throw new Error('A lista de Controle de Pedidos já está com todas as 60 linhas preenchidas hoje.');
  }

  const nextRows = [...currentData.rows];
  nextRows[slotIdx] = {
    pedido: slotIdx + 1,
    cliente: fallbackClienteText,
    separador: cleanSep.slice(0, 80),
    obs: '',
    prioridade: false
  };

  const savedRes = await saveCurrentOrderControl({
    dateKey: currentData.dateKey,
    notaAnterior: currentData.notaAnterior,
    rows: nextRows
  });

  return {
    data: savedRes.data,
    assignedPedido: slotIdx + 1,
    clienteText: fallbackClienteText
  };
}

export async function fetchSavedSeparators(options?: {
  forceRefresh?: boolean;
}): Promise<string[]> {
  if (!options?.forceRefresh) {
    const cached = memGet<string[]>(MEM_ORDER_SEPARATORS_KEY);
    if (cached) return cached;
  }

  return withInFlight(MEM_ORDER_SEPARATORS_KEY, async () => {
    // 1. Server API
    try {
      const res = await tryProxyFetch('/api/order-control/separators', {
        method: 'GET',
        cache: 'no-store'
      });
      if (res?.ok) {
        const json = await res.json();
        if (Array.isArray(json?.separators)) {
          const clean = sanitizeSeparatorsList(json.separators);
          saveLocalSeparators(clean);
          memSet(MEM_ORDER_SEPARATORS_KEY, clean, CACHE_TTL.ORDER_SEPARATORS_MS);
          if (clean.length > 0) return clean;
        }
      }
    } catch {
      // fallback to Firestore / local cache
    }

    // 2. Firestore mirror (orderControlDaily/separators)
    try {
      const snap = await getDoc(doc(db, CURRENT_DOC_COLLECTION, SEPARATORS_DOC_ID));
      if (snap.exists()) {
        const raw = snap.data() as { names?: unknown };
        const clean = sanitizeSeparatorsList(raw?.names);
        if (clean.length > 0) {
          saveLocalSeparators(clean);
          memSet(MEM_ORDER_SEPARATORS_KEY, clean, CACHE_TTL.ORDER_SEPARATORS_MS);
          return clean;
        }
      }
    } catch {
      // non-blocking fallback
    }

    // 3. Local cache fallback
    const local = readLocalSeparators();
    memSet(MEM_ORDER_SEPARATORS_KEY, local, CACHE_TTL.ORDER_SEPARATORS_MS);
    return local;
  });
}

export async function addSavedSeparator(name: string): Promise<{ separators: string[]; added: string }> {
  const token = await getIdTokenOrNull();
  if (!token) {
    throw new Error('Sessão administrativa necessária para cadastrar separador.');
  }

  const cleanName = normalizeSeparatorName(name);
  if (!cleanName) {
    throw new Error('Informe o nome do separador.');
  }

  let serverList: string[] | null = null;
  try {
    const res = await tryProxyFetch('/api/order-control/separators', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({ name: cleanName })
    });
    if (res) {
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json?.error || 'Erro ao salvar separador.');
      }
      if (Array.isArray(json?.separators)) {
        serverList = sanitizeSeparatorsList(json.separators);
      }
    }
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg.includes('administradores') || msg.includes('Sessão') || msg.includes('Informe')) {
      throw err;
    }
  }

  const nextList = serverList ?? sanitizeSeparatorsList([...readLocalSeparators(), cleanName]);
  saveLocalSeparators(nextList);
  memSet(MEM_ORDER_SEPARATORS_KEY, nextList, CACHE_TTL.ORDER_SEPARATORS_MS);
  memDelete(MEM_ORDER_CURRENT_KEY);

  try {
    await setDoc(doc(db, CURRENT_DOC_COLLECTION, SEPARATORS_DOC_ID), {
      names: nextList,
      updatedAt: new Date().toISOString(),
      ...(auth.currentUser?.email ? { updatedBy: String(auth.currentUser.email) } : {})
    });
  } catch {
    // non-blocking Firestore mirror
  }

  notifyOrderControlBroadcast({ separators: nextList });
  return { separators: nextList, added: cleanName };
}

export async function removeSavedSeparator(name: string): Promise<string[]> {
  const token = await getIdTokenOrNull();
  if (!token) {
    throw new Error('Sessão administrativa necessária para remover separador.');
  }

  const cleanName = normalizeSeparatorName(name);
  if (!cleanName) {
    throw new Error('Nome do separador inválido.');
  }

  let serverList: string[] | null = null;
  try {
    const res = await tryProxyFetch(
      `/api/order-control/separators?name=${encodeURIComponent(cleanName)}`,
      {
        method: 'DELETE',
        headers: {
          Authorization: `Bearer ${token}`
        }
      }
    );
    if (res) {
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json?.error || 'Erro ao remover separador.');
      }
      if (Array.isArray(json?.separators)) {
        serverList = sanitizeSeparatorsList(json.separators);
      }
    }
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg.includes('administradores') || msg.includes('Sessão')) {
      throw err;
    }
  }

  const nextList =
    serverList ?? readLocalSeparators().filter(s => normalizeSeparatorName(s) !== cleanName);
  saveLocalSeparators(nextList);
  memSet(MEM_ORDER_SEPARATORS_KEY, nextList, CACHE_TTL.ORDER_SEPARATORS_MS);
  memDelete(MEM_ORDER_CURRENT_KEY);

  try {
    await setDoc(doc(db, CURRENT_DOC_COLLECTION, SEPARATORS_DOC_ID), {
      names: nextList,
      updatedAt: new Date().toISOString(),
      ...(auth.currentUser?.email ? { updatedBy: String(auth.currentUser.email) } : {})
    });
  } catch {
    // non-blocking Firestore mirror
  }

  notifyOrderControlBroadcast({ separators: nextList });
  return nextList;
}

export async function requestOrderSeparation(payload: {
  dateKey: string;
  pedido: number;
  cliente: string;
  separador: string;
}): Promise<{ request: OrderSeparatorRequest; requests: OrderSeparatorRequest[] }> {
  const todayKey = payload.dateKey || getSaoPauloDateKey();
  const pedido = Number(payload.pedido);
  const cleanSep = normalizeSeparatorName(payload.separador);
  const cleanCliente = String(payload.cliente ?? '').trim().slice(0, 140).toUpperCase();

  if (!Number.isInteger(pedido) || pedido < 1 || pedido > 60) {
    throw new Error('Número do pedido inválido.');
  }
  if (!cleanCliente) {
    throw new Error('Este pedido não possui cliente preenchido.');
  }
  if (!cleanSep) {
    throw new Error('Selecione seu nome na lista de separadores.');
  }

  let serverReq: OrderSeparatorRequest | null = null;
  let serverList: OrderSeparatorRequest[] | null = null;

  try {
    const res = await tryProxyFetch('/api/order-control/separator-request', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dateKey: todayKey,
        pedido,
        separador: cleanSep
      })
    });
    if (res) {
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json?.error || 'Não foi possível solicitar a marcação de separação.');
      }
      if (json?.request) {
        serverReq = sanitizeOrderRequestsList([json.request], todayKey)[0] || null;
      }
      if (Array.isArray(json?.requests)) {
        serverList = sanitizeOrderRequestsList(json.requests, todayKey);
      }
    }
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (
      msg.includes('cadastrado pelo administrador') ||
      msg.includes('já foi separado') ||
      msg.includes('não possui cliente') ||
      msg.includes('virou após 00h') ||
      msg.includes('Número do pedido inválido') ||
      msg.includes('Selecione')
    ) {
      throw err;
    }
  }

  const reqId = makeOrderRequestId(todayKey, pedido);
  let fsSynced = false;

  // Firestore write strictly compliant with firestore.rules for /orderControlRequests/{requestId}
  try {
    const reqRef = doc(db, REQUESTS_COLLECTION, reqId);
    const existingSnap = await getDoc(reqRef);
    if (existingSnap.exists()) {
      const existingData = existingSnap.data() as { status?: string };
      if (existingData?.status === 'aceito') {
        if (!serverReq) {
          throw new Error('Este pedido já foi aceito pelo administrador.');
        }
      } else {
        await updateDoc(reqRef, {
          separador: cleanSep,
          status: 'pendente',
          updatedAt: serverTimestamp()
        });
        fsSynced = true;
      }
    } else {
      await setDoc(reqRef, {
        id: reqId,
        dateKey: todayKey,
        pedido,
        cliente: cleanCliente,
        separador: cleanSep,
        status: 'pendente',
        requestedAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
      fsSynced = true;
    }
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg.includes('já foi aceito')) {
      throw err;
    }
    if (!serverReq) {
      const code = String(err?.code || '');
      if (code.includes('permission-denied')) {
        throw new Error(
          'Não foi possível registrar a solicitação. Verifique se o seu nome existe na lista de separadores criada pelo administrador.'
        );
      }
      throw new Error(msg || 'Não foi possível enviar a solicitação de separação.');
    }
  }

  const nowIso = new Date().toISOString();
  const effectiveReq: OrderSeparatorRequest = serverReq || {
    id: reqId,
    dateKey: todayKey,
    pedido,
    cliente: cleanCliente,
    separador: cleanSep,
    status: 'pendente',
    requestedAt: nowIso,
    updatedAt: nowIso
  };

  const nextList = serverList
    ? serverList
    : sanitizeOrderRequestsList(
        [...readLocalRequests(todayKey).filter(r => r.id !== reqId), effectiveReq],
        todayKey
      );

  if (serverReq || fsSynced) {
    saveLocalRequests(nextList, todayKey);
    memSet(MEM_ORDER_REQUESTS_KEY, nextList, CACHE_TTL.ORDER_CONTROL_MS);
    notifyOrderControlBroadcast({ requests: nextList });
  }

  return { request: effectiveReq, requests: nextList };
}

export async function cancelOrderSeparationRequest(payload: {
  dateKey: string;
  pedido: number;
}): Promise<{ requests: OrderSeparatorRequest[] }> {
  const todayKey = payload.dateKey || getSaoPauloDateKey();
  const pedido = Number(payload.pedido);
  if (!Number.isInteger(pedido) || pedido < 1 || pedido > 60) {
    throw new Error('Número do pedido inválido.');
  }

  let serverList: OrderSeparatorRequest[] | null = null;
  try {
    const res = await tryProxyFetch('/api/order-control/separator-request/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pedido })
    });
    if (res?.ok) {
      const json = await res.json().catch(() => ({}));
      if (Array.isArray(json?.requests)) {
        serverList = sanitizeOrderRequestsList(json.requests, todayKey);
      }
    }
  } catch {
    // fallback to Firestore
  }

  const reqId = makeOrderRequestId(todayKey, pedido);
  try {
    const reqRef = doc(db, REQUESTS_COLLECTION, reqId);
    const snap = await getDoc(reqRef);
    if (snap.exists() && snap.data()?.status === 'pendente') {
      await updateDoc(reqRef, {
        status: 'cancelado',
        updatedAt: serverTimestamp()
      });
    }
  } catch {
    // non-blocking if rules aren't deployed or offline
  }

  const nowIso = new Date().toISOString();
  const nextList = serverList
    ? serverList
    : readLocalRequests(todayKey).map(r =>
        r.id === reqId && r.status === 'pendente'
          ? { ...r, status: 'cancelado' as const, updatedAt: nowIso }
          : r
      );

  saveLocalRequests(nextList, todayKey);
  memSet(MEM_ORDER_REQUESTS_KEY, nextList, CACHE_TTL.ORDER_CONTROL_MS);
  notifyOrderControlBroadcast({ requests: nextList });
  return { requests: nextList };
}

export async function resolveOrderSeparationRequest(payload: {
  action: 'accept' | 'reject';
  pedido?: number;
  acceptAll?: boolean;
  currentData: DailyOrderControlData;
  requests: OrderSeparatorRequest[];
}): Promise<{ data: DailyOrderControlData; requests: OrderSeparatorRequest[]; resolvedCount: number }> {
  const token = await getIdTokenOrNull();
  if (!token) {
    throw new Error('Sessão administrativa necessária para aceitar ou recusar solicitações.');
  }

  const todayKey = payload.currentData.dateKey || getSaoPauloDateKey();
  let serverData: DailyOrderControlData | null = null;
  let serverList: OrderSeparatorRequest[] | null = null;
  let resolvedCount = 0;

  try {
    const res = await tryProxyFetch('/api/order-control/separator-request/resolve', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        action: payload.action,
        ...(payload.acceptAll ? { acceptAll: true } : { pedido: payload.pedido })
      })
    });
    if (res) {
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json?.error || 'Não foi possível processar a solicitação.');
      }
      if (json?.data) {
        serverData = {
          dateKey: String(json.data.dateKey || todayKey),
          dateLabel: String(json.data.dateLabel || formatPtBrDateFromKey(todayKey)),
          notaAnterior: String(json.data.notaAnterior ?? ''),
          rows: normalizeDailyOrderRows(json.data.rows),
          updatedAt: String(json.data.updatedAt || new Date().toISOString()),
          ...(json.data.updatedBy ? { updatedBy: String(json.data.updatedBy) } : {})
        };
      }
      if (Array.isArray(json?.requests)) {
        serverList = sanitizeOrderRequestsList(json.requests, todayKey);
      }
      resolvedCount = Number(json?.resolvedCount || 0);
    }
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (
      msg.includes('administradores') ||
      msg.includes('Sessão') ||
      msg.includes('Ação inválida') ||
      msg.includes('Nenhuma solicitação')
    ) {
      throw err;
    }
  }

  const nowIso = new Date().toISOString();
  const updaterEmail = auth.currentUser?.email ? String(auth.currentUser.email) : '';
  const targets = payload.acceptAll
    ? payload.requests.filter(r => r.status === 'pendente')
    : payload.requests.filter(r => r.status === 'pendente' && r.pedido === payload.pedido);

  const nextRows = payload.currentData.rows.map(r => ({ ...r }));
  let changedData = false;
  const updatedById = new Map<string, OrderSeparatorRequest>();

  for (const t of targets) {
    const rowIdx = t.pedido - 1;
    if (payload.action === 'accept' && nextRows[rowIdx] && nextRows[rowIdx].cliente.trim()) {
      nextRows[rowIdx] = {
        ...nextRows[rowIdx],
        separador: normalizeSeparatorName(t.separador)
      };
      changedData = true;
      updatedById.set(t.id, {
        ...t,
        status: 'aceito',
        updatedAt: nowIso,
        resolvedAt: nowIso,
        resolvedBy: updaterEmail || 'ADM'
      });
    } else {
      updatedById.set(t.id, {
        ...t,
        status: 'recusado',
        updatedAt: nowIso,
        resolvedAt: nowIso,
        resolvedBy: updaterEmail || 'ADM'
      });
    }
  }

  const effectiveData: DailyOrderControlData = serverData || {
    ...payload.currentData,
    rows: changedData ? nextRows : payload.currentData.rows,
    updatedAt: changedData ? nowIso : payload.currentData.updatedAt,
    ...(changedData && updaterEmail ? { updatedBy: updaterEmail } : {})
  };

  const effectiveList: OrderSeparatorRequest[] =
    serverList ||
    payload.requests.map(r => (updatedById.has(r.id) ? updatedById.get(r.id)! : r));

  // Best-effort Firestore mirror (keeps orderControlDaily/current and orderControlRequests synced)
  try {
    if (changedData || serverData) {
      await setDoc(doc(db, CURRENT_DOC_COLLECTION, CURRENT_DOC_ID), effectiveData);
    }
    for (const t of targets) {
      const reqRef = doc(db, REQUESTS_COLLECTION, t.id);
      const snap = await getDoc(reqRef);
      if (snap.exists()) {
        await updateDoc(reqRef, {
          status: payload.action === 'accept' ? 'aceito' : 'recusado',
          resolvedAt: serverTimestamp(),
          resolvedBy: 'ADM',
          updatedAt: serverTimestamp()
        });
      }
    }
  } catch {
    // non-blocking if rules aren't deployed yet
  }

  saveLocalCurrent(effectiveData);
  saveLocalRequests(effectiveList, effectiveData.dateKey);
  memSet(MEM_ORDER_REQUESTS_KEY, effectiveList, CACHE_TTL.ORDER_CONTROL_MS);
  memSet(
    MEM_ORDER_CURRENT_KEY,
    {
      data: effectiveData,
      rolledOverFrom: null,
      separators: memGet<string[]>(MEM_ORDER_SEPARATORS_KEY) ?? undefined,
      requests: effectiveList
    },
    CACHE_TTL.ORDER_CONTROL_MS
  );
  notifyOrderControlBroadcast({ data: effectiveData, requests: effectiveList });

  return {
    data: effectiveData,
    requests: effectiveList,
    resolvedCount: resolvedCount || targets.length
  };
}

export async function saveOrderShortageNote(payload: {
  dateKey: string;
  pedido: number;
  cliente: string;
  note: string;
}): Promise<{ shortageNote: OrderShortageNote; shortageNotes: OrderShortageNote[] }> {
  const todayKey = payload.dateKey || getSaoPauloDateKey();
  const pedido = Number(payload.pedido);
  const cleanCliente = String(payload.cliente ?? '').trim().slice(0, 140).toUpperCase();
  const cleanNote = String(payload.note ?? '').trim().slice(0, ORDER_SHORTAGE_NOTE_MAX_LENGTH);

  if (!Number.isInteger(pedido) || pedido < 1 || pedido > 60) {
    throw new Error('Número do pedido inválido.');
  }
  if (!cleanCliente) {
    throw new Error('Este pedido não possui cliente preenchido.');
  }
  if (!cleanNote) {
    throw new Error('Digite a observação de falta de itens antes de confirmar.');
  }

  let serverNote: OrderShortageNote | null = null;
  let serverList: OrderShortageNote[] | null = null;

  try {
    const res = await tryProxyFetch('/api/order-control/shortage-note', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        dateKey: todayKey,
        pedido,
        note: cleanNote
      })
    });
    if (res) {
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json?.error || 'Não foi possível salvar a observação.');
      }
      if (json?.shortageNote) {
        serverNote = sanitizeOrderShortageNotesList([json.shortageNote], todayKey)[0] || null;
      }
      if (Array.isArray(json?.shortageNotes)) {
        serverList = sanitizeOrderShortageNotesList(json.shortageNotes, todayKey);
      }
    }
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (
      msg.includes('Digite a observação') ||
      msg.includes('máximo') ||
      msg.includes('não possui cliente') ||
      msg.includes('virou após 00h') ||
      msg.includes('Número do pedido inválido')
    ) {
      throw err;
    }
  }

  const noteId = makeOrderRequestId(todayKey, pedido);
  let fsSynced = false;

  // Best-effort Firestore mirror compliant with /orderControlNotes/{noteId}
  try {
    const noteRef = doc(db, SHORTAGE_NOTES_COLLECTION, noteId);
    const existingSnap = await getDoc(noteRef);
    if (existingSnap.exists()) {
      await updateDoc(noteRef, {
        note: cleanNote,
        updatedAt: serverTimestamp()
      });
    } else {
      await setDoc(noteRef, {
        id: noteId,
        dateKey: todayKey,
        pedido,
        cliente: cleanCliente,
        note: cleanNote,
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp()
      });
    }
    fsSynced = true;
  } catch (err: any) {
    if (!serverNote) {
      const code = String(err?.code || '');
      if (code.includes('permission-denied')) {
        throw new Error(
          'Permissão negada ao gravar a observação no Firebase. Publique as regras atualizadas de firestore.rules.'
        );
      }
      throw new Error(err?.message || 'Não foi possível salvar a observação de falta de itens.');
    }
  }

  const nowIso = new Date().toISOString();
  const effectiveNote: OrderShortageNote = serverNote || {
    id: noteId,
    dateKey: todayKey,
    pedido,
    cliente: cleanCliente,
    note: cleanNote,
    createdAt: nowIso,
    updatedAt: nowIso
  };

  const nextList = serverList
    ? serverList
    : sanitizeOrderShortageNotesList(
        [...readLocalShortageNotes(todayKey).filter(n => n.id !== noteId), effectiveNote],
        todayKey
      );

  if (serverNote || fsSynced) {
    saveLocalShortageNotes(nextList, todayKey);
    memSet(MEM_ORDER_SHORTAGE_NOTES_KEY, nextList, CACHE_TTL.ORDER_CONTROL_MS);
    notifyOrderControlBroadcast({ shortageNotes: nextList });
  }

  return { shortageNote: effectiveNote, shortageNotes: nextList };
}

export async function deleteOrderShortageNote(payload: {
  dateKey: string;
  pedido: number;
}): Promise<{ shortageNotes: OrderShortageNote[] }> {
  const token = await getIdTokenOrNull();
  if (!token) {
    throw new Error('Sessão administrativa necessária para remover observações.');
  }

  const todayKey = payload.dateKey || getSaoPauloDateKey();
  const pedido = Number(payload.pedido);
  if (!Number.isInteger(pedido) || pedido < 1 || pedido > 60) {
    throw new Error('Número do pedido inválido.');
  }

  let serverList: OrderShortageNote[] | null = null;
  try {
    const res = await tryProxyFetch(`/api/order-control/shortage-note/${pedido}`, {
      method: 'DELETE',
      headers: {
        Authorization: `Bearer ${token}`
      }
    });
    if (res) {
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json?.error || 'Não foi possível remover a observação.');
      }
      if (Array.isArray(json?.shortageNotes)) {
        serverList = sanitizeOrderShortageNotesList(json.shortageNotes, todayKey);
      }
    }
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg.includes('administradores') || msg.includes('Sessão')) {
      throw err;
    }
  }

  const noteId = makeOrderRequestId(todayKey, pedido);
  try {
    await deleteDoc(doc(db, SHORTAGE_NOTES_COLLECTION, noteId));
  } catch {
    // non-blocking
  }

  const nextList =
    serverList ?? readLocalShortageNotes(todayKey).filter(n => n.id !== noteId);
  saveLocalShortageNotes(nextList, todayKey);
  memSet(MEM_ORDER_SHORTAGE_NOTES_KEY, nextList, CACHE_TTL.ORDER_CONTROL_MS);
  notifyOrderControlBroadcast({ shortageNotes: nextList });
  return { shortageNotes: nextList };
}

export function subscribeToOrderControlUpdates(options: {
  isAdmin: boolean;
  onUpdate: (payload: {
    data?: DailyOrderControlData;
    separators?: string[];
    requests?: OrderSeparatorRequest[];
    shortageNotes?: OrderShortageNote[];
    rolledOverFrom?: string | null;
    source: 'sse' | 'firestore' | 'broadcast';
  }) => void;
  onSseStatusChange?: (connected: boolean) => void;
}): () => void {
  const cleanups: Array<() => void> = [];
  let disposed = false;

  const normalizeIncomingData = (raw: any): DailyOrderControlData | undefined => {
    if (!raw || typeof raw !== 'object' || !raw.dateKey) return undefined;
    const dk = String(raw.dateKey);
    return {
      dateKey: dk,
      dateLabel: String(raw.dateLabel || formatPtBrDateFromKey(dk)),
      notaAnterior: String(raw.notaAnterior ?? ''),
      rows: normalizeDailyOrderRows(raw.rows),
      updatedAt: String(raw.updatedAt || new Date().toISOString()),
      ...(raw.updatedBy ? { updatedBy: String(raw.updatedBy) } : {})
    };
  };

  // 1. Same-browser multi-tab instant sync
  if (typeof window !== 'undefined' && typeof BroadcastChannel !== 'undefined') {
    try {
      const channel = new BroadcastChannel(BROADCAST_CHANNEL_NAME);
      channel.onmessage = evt => {
        if (disposed || !evt?.data) return;
        const nextData = normalizeIncomingData(evt.data.data);
        const nextSeps = Array.isArray(evt.data.separators)
          ? sanitizeSeparatorsList(evt.data.separators)
          : undefined;
        const nextReqs = Array.isArray(evt.data.requests)
          ? sanitizeOrderRequestsList(evt.data.requests, nextData?.dateKey || getSaoPauloDateKey())
          : undefined;
        const nextNotes = Array.isArray(evt.data.shortageNotes)
          ? sanitizeOrderShortageNotesList(
              evt.data.shortageNotes,
              nextData?.dateKey || getSaoPauloDateKey()
            )
          : undefined;
        if (nextData) {
          saveLocalCurrent(nextData);
          memSet(
            MEM_ORDER_CURRENT_KEY,
            {
              data: nextData,
              rolledOverFrom: evt.data.rolledOverFrom || null,
              separators: nextSeps ?? memGet<string[]>(MEM_ORDER_SEPARATORS_KEY) ?? undefined,
              requests: nextReqs ?? memGet<OrderSeparatorRequest[]>(MEM_ORDER_REQUESTS_KEY) ?? undefined,
              shortageNotes:
                nextNotes ?? memGet<OrderShortageNote[]>(MEM_ORDER_SHORTAGE_NOTES_KEY) ?? undefined
            },
            CACHE_TTL.ORDER_CONTROL_MS
          );
        }
        if (nextSeps) {
          saveLocalSeparators(nextSeps);
          memSet(MEM_ORDER_SEPARATORS_KEY, nextSeps, CACHE_TTL.ORDER_SEPARATORS_MS);
        }
        if (nextReqs) {
          saveLocalRequests(nextReqs, nextData?.dateKey || getSaoPauloDateKey());
          memSet(MEM_ORDER_REQUESTS_KEY, nextReqs, CACHE_TTL.ORDER_CONTROL_MS);
        }
        if (nextNotes) {
          saveLocalShortageNotes(nextNotes, nextData?.dateKey || getSaoPauloDateKey());
          memSet(MEM_ORDER_SHORTAGE_NOTES_KEY, nextNotes, CACHE_TTL.ORDER_CONTROL_MS);
        }
        if (nextData || nextSeps || nextReqs || nextNotes) {
          options.onUpdate({
            data: nextData,
            separators: nextSeps,
            requests: nextReqs,
            shortageNotes: nextNotes,
            rolledOverFrom: evt.data.rolledOverFrom || null,
            source: 'broadcast'
          });
        }
      };
      cleanups.push(() => channel.close());
    } catch {
      // ignore BroadcastChannel failures
    }
  }

  // 2. Server-Sent Events stream (instant cross-device updates when Express backend is running)
  if (typeof window !== 'undefined' && typeof EventSource !== 'undefined' && shouldTryBackendProxy()) {
    try {
      const es = new EventSource('/api/order-control/stream');
      es.onopen = () => {
        if (!disposed) options.onSseStatusChange?.(true);
      };
      es.onerror = () => {
        if (!disposed) options.onSseStatusChange?.(false);
      };
      es.addEventListener('update', (evt: MessageEvent) => {
        if (disposed) return;
        try {
          const parsed = JSON.parse(evt.data);
          const nextData = normalizeIncomingData(parsed?.data);
          const nextSeps = Array.isArray(parsed?.separators)
            ? sanitizeSeparatorsList(parsed.separators)
            : undefined;
          const nextReqs = Array.isArray(parsed?.requests)
            ? sanitizeOrderRequestsList(parsed.requests, nextData?.dateKey || getSaoPauloDateKey())
            : undefined;
          const nextNotes = Array.isArray(parsed?.shortageNotes)
            ? sanitizeOrderShortageNotesList(
                parsed.shortageNotes,
                nextData?.dateKey || getSaoPauloDateKey()
              )
            : undefined;
          if (nextData) {
            saveLocalCurrent(nextData);
            memSet(
              MEM_ORDER_CURRENT_KEY,
              {
                data: nextData,
                rolledOverFrom: parsed?.rolledOverFrom || null,
                separators: nextSeps ?? memGet<string[]>(MEM_ORDER_SEPARATORS_KEY) ?? undefined,
                requests: nextReqs ?? memGet<OrderSeparatorRequest[]>(MEM_ORDER_REQUESTS_KEY) ?? undefined,
                shortageNotes:
                  nextNotes ?? memGet<OrderShortageNote[]>(MEM_ORDER_SHORTAGE_NOTES_KEY) ?? undefined
              },
              CACHE_TTL.ORDER_CONTROL_MS
            );
          }
          if (nextSeps) {
            saveLocalSeparators(nextSeps);
            memSet(MEM_ORDER_SEPARATORS_KEY, nextSeps, CACHE_TTL.ORDER_SEPARATORS_MS);
          }
          if (nextReqs) {
            saveLocalRequests(nextReqs, nextData?.dateKey || getSaoPauloDateKey());
            memSet(MEM_ORDER_REQUESTS_KEY, nextReqs, CACHE_TTL.ORDER_CONTROL_MS);
          }
          if (nextNotes) {
            saveLocalShortageNotes(nextNotes, nextData?.dateKey || getSaoPauloDateKey());
            memSet(MEM_ORDER_SHORTAGE_NOTES_KEY, nextNotes, CACHE_TTL.ORDER_CONTROL_MS);
          }
          if (nextData || nextSeps || nextReqs || nextNotes) {
            options.onUpdate({
              data: nextData,
              separators: nextSeps,
              requests: nextReqs,
              shortageNotes: nextNotes,
              rolledOverFrom: parsed?.rolledOverFrom || null,
              source: 'sse'
            });
          }
        } catch {
          // ignore malformed event payload
        }
      });
      cleanups.push(() => {
        options.onSseStatusChange?.(false);
        es.close();
      });
    } catch {
      options.onSseStatusChange?.(false);
    }
  }

  // 3. Firestore real-time listener (covers cross-device sync on static hosts & Firebase mirror updates)
  try {
    const unsubCurrent = onSnapshot(
      doc(db, CURRENT_DOC_COLLECTION, CURRENT_DOC_ID),
      snap => {
        if (disposed || !snap.exists()) return;
        const todayKey = getSaoPauloDateKey();
        const raw = snap.data();
        const nextData = normalizeIncomingData(raw);
        if (!nextData || nextData.dateKey !== todayKey) return;
        const cached = memGet<{
          data: DailyOrderControlData;
          rolledOverFrom: string | null;
          separators?: string[];
          requests?: OrderSeparatorRequest[];
          shortageNotes?: OrderShortageNote[];
        }>(MEM_ORDER_CURRENT_KEY);
        if (!cached?.data?.updatedAt || nextData.updatedAt >= cached.data.updatedAt) {
          saveLocalCurrent(nextData);
          memSet(
            MEM_ORDER_CURRENT_KEY,
            {
              data: nextData,
              rolledOverFrom: null,
              separators: memGet<string[]>(MEM_ORDER_SEPARATORS_KEY) ?? undefined,
              requests: memGet<OrderSeparatorRequest[]>(MEM_ORDER_REQUESTS_KEY) ?? undefined,
              shortageNotes: memGet<OrderShortageNote[]>(MEM_ORDER_SHORTAGE_NOTES_KEY) ?? undefined
            },
            CACHE_TTL.ORDER_CONTROL_MS
          );
        }
        options.onUpdate({
          data: nextData,
          rolledOverFrom: null,
          source: 'firestore'
        });
      },
      () => {
        // Silent fallback if Firestore listener is unavailable
      }
    );
    cleanups.push(unsubCurrent);
  } catch {
    // ignore listener setup failure
  }

  // Listen to saved separator names for BOTH admin and public users so dropdown stays fresh
  try {
    const unsubSeps = onSnapshot(
      doc(db, CURRENT_DOC_COLLECTION, SEPARATORS_DOC_ID),
      snap => {
        if (disposed || !snap.exists()) return;
        const raw = snap.data() as { names?: unknown };
        const nextSeps = sanitizeSeparatorsList(raw?.names);
        saveLocalSeparators(nextSeps);
        memSet(MEM_ORDER_SEPARATORS_KEY, nextSeps, CACHE_TTL.ORDER_SEPARATORS_MS);
        options.onUpdate({
          separators: nextSeps,
          source: 'firestore'
        });
      },
      () => {
        // Silent fallback
      }
    );
    cleanups.push(unsubSeps);
  } catch {
    // ignore listener setup failure
  }

  // Listen to today's pending separation requests in real time for both public & ADM views
  try {
    const todayKey = getSaoPauloDateKey();
    const unsubReqs = onSnapshot(
      query(collection(db, REQUESTS_COLLECTION), where('dateKey', '==', todayKey), limit(60)),
      snap => {
        if (disposed) return;
        const nextReqs = sanitizeOrderRequestsList(
          snap.docs.map(d => ({ ...d.data(), id: d.id })),
          todayKey
        );
        saveLocalRequests(nextReqs, todayKey);
        memSet(MEM_ORDER_REQUESTS_KEY, nextReqs, CACHE_TTL.ORDER_CONTROL_MS);
        options.onUpdate({
          requests: nextReqs,
          source: 'firestore'
        });
      },
      () => {
        // Silent fallback if rules haven't been deployed yet
      }
    );
    cleanups.push(unsubReqs);
  } catch {
    // ignore listener setup failure
  }

  // Listen to today's shortage notes in real time for both public & ADM views
  try {
    const todayKey = getSaoPauloDateKey();
    const unsubNotes = onSnapshot(
      query(
        collection(db, SHORTAGE_NOTES_COLLECTION),
        where('dateKey', '==', todayKey),
        limit(60)
      ),
      snap => {
        if (disposed) return;
        const nextNotes = sanitizeOrderShortageNotesList(
          snap.docs.map(d => ({ ...d.data(), id: d.id })),
          todayKey
        );
        saveLocalShortageNotes(nextNotes, todayKey);
        memSet(MEM_ORDER_SHORTAGE_NOTES_KEY, nextNotes, CACHE_TTL.ORDER_CONTROL_MS);
        options.onUpdate({
          shortageNotes: nextNotes,
          source: 'firestore'
        });
      },
      () => {
        // Silent fallback if rules haven't been deployed yet
      }
    );
    cleanups.push(unsubNotes);
  } catch {
    // ignore listener setup failure
  }

  return () => {
    disposed = true;
    for (const fn of cleanups) {
      try {
        fn();
      } catch {
        // ignore cleanup errors
      }
    }
  };
}
