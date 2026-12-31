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
  OrderSheetStatus,
  OrderShortageNote,
  ORDER_SHORTAGE_NOTE_MAX_LENGTH
} from '../types';
import { CACHE_TTL, memGet, memSet, memDelete, withInFlight } from './smartCache';

const CURRENT_DOC_COLLECTION = 'orderControlDaily';
const CURRENT_DOC_ID = 'current';
const SEPARATORS_DOC_ID = 'separators';
const PUBLIC_ARCHIVED_DOC_ID = 'publicArchived';
const HISTORY_COLLECTION = 'orderControlHistory';
const REQUESTS_COLLECTION = 'orderControlRequests';
const SHORTAGE_NOTES_COLLECTION = 'orderControlNotes';
const LOCAL_CACHE_KEY = 'sf_order_control_current_v1';
const LOCAL_HISTORY_KEY = 'sf_order_control_history_v1';
const LOCAL_SEPARATORS_KEY = 'sf_order_control_separators_v1';
const LOCAL_ENTRIES_KEY = 'sf_order_control_sep_entries_v1';
const LOCAL_DEPARTURES_KEY = 'sf_order_control_sep_departures_v1';
const LOCAL_BLOCKED_KEY = 'sf_order_control_sep_blocked_v1';
const LOCAL_REQUESTS_KEY = 'sf_order_control_requests_v1';
const LOCAL_SHORTAGE_NOTES_KEY = 'sf_order_control_shortage_notes_v1';
const LOCAL_PUBLIC_ARCHIVED_KEY = 'sf_order_control_public_archived_v1';
const MEM_ORDER_CURRENT_KEY = 'order_control_current_v1';
const MEM_ORDER_HISTORY_KEY = 'order_control_history_v1';
const MEM_ORDER_SEPARATORS_KEY = 'order_control_separators_v1';
const MEM_ORDER_ENTRIES_KEY = 'order_control_sep_entries_v1';
const MEM_ORDER_DEPARTURES_KEY = 'order_control_sep_departures_v1';
const MEM_ORDER_BLOCKED_KEY = 'order_control_sep_blocked_v1';
const MEM_ORDER_REQUESTS_KEY = 'order_control_requests_v1';
const MEM_ORDER_SHORTAGE_NOTES_KEY = 'order_control_shortage_notes_v1';
const BROADCAST_CHANNEL_NAME = 'sf_order_control_sync_v1';

export type OrderControlPatchOp =
  | {
      type: 'row';
      index: number;
      fields: Partial<
        Pick<DailyOrderRow, 'cliente' | 'separador' | 'obs' | 'prioridade' | 'separado' | 'digitando'>
      >;
    }
  | { type: 'clear_row'; index: number }
  | { type: 'nota'; notaAnterior: string }
  | { type: 'status'; status: OrderSheetStatus };

export type OrderControlPatch =
  | OrderControlPatchOp
  | { type: 'batch'; ops: OrderControlPatchOp[] };

function notifyOrderControlBroadcast(payload: {
  data?: DailyOrderControlData;
  separators?: string[];
  separatorEntries?: Record<string, string>;
  separatorDepartures?: Record<string, string>;
  blockedSeparators?: string[];
  requests?: OrderSeparatorRequest[];
  shortageNotes?: OrderShortageNote[];
  latestArchived?: DailyOrderHistoryRecord | null;
  activeOpenHistory?: DailyOrderHistoryRecord | null;
  archivedRequests?: OrderSeparatorRequest[];
  archivedShortageNotes?: OrderShortageNote[];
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
  let nextStatus = base.status;
  const ops: OrderControlPatchOp[] = patch.type === 'batch' ? patch.ops : [patch];

  for (const op of ops) {
    if (op.type === 'row' && op.index >= 0 && op.index < nextRows.length) {
      const target = { ...nextRows[op.index] };
      if ('cliente' in op.fields) {
        target.cliente = String(op.fields.cliente ?? '').slice(0, 140).toUpperCase();
      }
      if ('separador' in op.fields) {
        const nextSep = String(op.fields.separador ?? '').slice(0, 80).toUpperCase();
        target.separador = nextSep;
        if (!nextSep.trim() && !('separado' in op.fields)) {
          target.separado = false;
        }
      }
      if ('obs' in op.fields) {
        target.obs = String(op.fields.obs ?? '').slice(0, 120).toUpperCase();
      }
      if ('prioridade' in op.fields) {
        target.prioridade = Boolean(op.fields.prioridade);
      }
      if ('separado' in op.fields) {
        target.separado = Boolean(op.fields.separado);
      }
      if ('digitando' in op.fields) {
        target.digitando = Boolean(op.fields.digitando);
      }
      nextRows[op.index] = target;
    } else if (op.type === 'clear_row' && op.index >= 0 && op.index < nextRows.length) {
      nextRows[op.index] = {
        pedido: op.index + 1,
        cliente: '',
        separador: '',
        obs: '',
        prioridade: false,
        separado: false,
        digitando: false
      };
    } else if (op.type === 'nota') {
      nextNota = String(op.notaAnterior ?? '').slice(0, 120).toUpperCase();
    } else if (op.type === 'status') {
      nextStatus = op.status;
    }
  }

  return {
    ...base,
    notaAnterior: nextNota,
    rows: nextRows,
    ...(nextStatus ? { status: nextStatus } : {})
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
    obs: '',
    prioridade: false,
    separado: false,
    digitando: false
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
      prioridade: Boolean(item.prioridade),
      separado: Boolean(item.separado),
      digitando: Boolean(item.digitando)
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
      ...(parsed.updatedBy ? { updatedBy: String(parsed.updatedBy) } : {}),
      ...(parsed.status === 'aberto' || parsed.status === 'concluido' ? { status: parsed.status } : {})
    };
  } catch {
    return null;
  }
}

function saveLocalHistory(history: DailyOrderHistoryRecord[]): void {
  try {
    localStorage.setItem(LOCAL_HISTORY_KEY, JSON.stringify(history.slice(0, 180)));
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

export function normalizeHistoryRecord(raw: unknown): DailyOrderHistoryRecord | null {
  if (!raw || typeof raw !== 'object') return null;
  const obj = raw as Partial<DailyOrderHistoryRecord>;
  const id = String(obj.id || obj.dateKey || '').trim();
  if (!id) return null;
  const dateKey =
    typeof obj.dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.dateKey)
      ? obj.dateKey
      : id.split('_')[0] || getSaoPauloDateKey();
  const rows = normalizeDailyOrderRows(obj.rows);
  const status: OrderSheetStatus = obj.status === 'aberto' ? 'aberto' : 'concluido';
  return {
    id,
    dateKey,
    dateLabel: String(obj.dateLabel || formatPtBrDateFromKey(dateKey)),
    notaAnterior: String(obj.notaAnterior ?? ''),
    rows,
    updatedAt: String(obj.updatedAt || obj.archivedAt || new Date().toISOString()),
    ...(obj.updatedBy ? { updatedBy: String(obj.updatedBy) } : {}),
    archivedAt: String(obj.archivedAt || new Date().toISOString()),
    filledCount: typeof obj.filledCount === 'number' ? obj.filledCount : countFilledDailyOrderRows(rows),
    status
  };
}

interface PublicArchivedCache {
  latestArchived: DailyOrderHistoryRecord | null;
  activeOpenHistory: DailyOrderHistoryRecord | null;
  archivedRequests?: OrderSeparatorRequest[];
  archivedShortageNotes?: OrderShortageNote[];
}

function saveLocalPublicArchived(payload: PublicArchivedCache): void {
  try {
    localStorage.setItem(LOCAL_PUBLIC_ARCHIVED_KEY, JSON.stringify(payload));
  } catch {
    // ignore storage errors
  }
}

function readLocalPublicArchived(): PublicArchivedCache {
  try {
    const raw = localStorage.getItem(LOCAL_PUBLIC_ARCHIVED_KEY);
    if (!raw) return { latestArchived: null, activeOpenHistory: null };
    const parsed = JSON.parse(raw) as Partial<PublicArchivedCache>;
    return {
      latestArchived: normalizeHistoryRecord(parsed?.latestArchived),
      activeOpenHistory: normalizeHistoryRecord(parsed?.activeOpenHistory),
      ...(Array.isArray(parsed?.archivedRequests) ? { archivedRequests: parsed.archivedRequests } : {}),
      ...(Array.isArray(parsed?.archivedShortageNotes) ? { archivedShortageNotes: parsed.archivedShortageNotes } : {})
    };
  } catch {
    return { latestArchived: null, activeOpenHistory: null };
  }
}

async function mirrorPublicArchivedToFirestoreIfAdmin(
  latestArchived: DailyOrderHistoryRecord | null,
  activeOpenHistory: DailyOrderHistoryRecord | null,
  throwOnError = false
): Promise<void> {
  if (!auth.currentUser) return;
  try {
    await setDoc(doc(db, CURRENT_DOC_COLLECTION, PUBLIC_ARCHIVED_DOC_ID), {
      latestArchived: latestArchived || null,
      activeOpenHistory: activeOpenHistory || null,
      updatedAt: new Date().toISOString()
    });
  } catch (err) {
    if (throwOnError) {
      throw err;
    }
  }
}

interface OrderCurrentMemCache {
  data: DailyOrderControlData;
  rolledOverFrom: string | null;
  separators?: string[];
  separatorEntries?: Record<string, string>;
  separatorDepartures?: Record<string, string>;
  blockedSeparators?: string[];
  requests?: OrderSeparatorRequest[];
  shortageNotes?: OrderShortageNote[];
  latestArchived?: DailyOrderHistoryRecord | null;
  activeOpenHistory?: DailyOrderHistoryRecord | null;
  archivedRequests?: OrderSeparatorRequest[];
  archivedShortageNotes?: OrderShortageNote[];
}

function writeMemCurrentPreservingMeta(patch: Partial<OrderCurrentMemCache> & { data: DailyOrderControlData }): void {
  const prev = memGet<OrderCurrentMemCache>(MEM_ORDER_CURRENT_KEY);
  memSet(
    MEM_ORDER_CURRENT_KEY,
    {
      ...(prev || {}),
      ...patch,
      rolledOverFrom: patch.rolledOverFrom !== undefined ? patch.rolledOverFrom : prev?.rolledOverFrom ?? null,
      separators: patch.separators ?? prev?.separators ?? memGet<string[]>(MEM_ORDER_SEPARATORS_KEY) ?? undefined,
      separatorEntries:
        patch.separatorEntries ??
        prev?.separatorEntries ??
        memGet<Record<string, string>>(MEM_ORDER_ENTRIES_KEY) ??
        undefined,
      separatorDepartures:
        patch.separatorDepartures ??
        prev?.separatorDepartures ??
        memGet<Record<string, string>>(MEM_ORDER_DEPARTURES_KEY) ??
        undefined,
      blockedSeparators:
        patch.blockedSeparators ??
        prev?.blockedSeparators ??
        memGet<string[]>(MEM_ORDER_BLOCKED_KEY) ??
        undefined,
      requests: patch.requests ?? prev?.requests ?? memGet<OrderSeparatorRequest[]>(MEM_ORDER_REQUESTS_KEY) ?? undefined,
      shortageNotes:
        patch.shortageNotes ?? prev?.shortageNotes ?? memGet<OrderShortageNote[]>(MEM_ORDER_SHORTAGE_NOTES_KEY) ?? undefined
    },
    CACHE_TTL.ORDER_CONTROL_MS
  );
}

function syncClienteIntoRequests(
  list: OrderSeparatorRequest[],
  rows: DailyOrderRow[]
): OrderSeparatorRequest[] {
  return list.map(r => {
    const rowCliente = String(rows[r.pedido - 1]?.cliente ?? '').slice(0, 140).toUpperCase().trim();
    if (!rowCliente || r.cliente === rowCliente) return r;
    return { ...r, cliente: rowCliente };
  });
}

function syncClienteIntoShortageNotes(
  list: OrderShortageNote[],
  rows: DailyOrderRow[]
): OrderShortageNote[] {
  return list.map(n => {
    const rowCliente = String(rows[n.pedido - 1]?.cliente ?? '').slice(0, 140).toUpperCase().trim();
    if (!rowCliente || n.cliente === rowCliente) return n;
    return { ...n, cliente: rowCliente };
  });
}

export function normalizeSeparatorName(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .toUpperCase();
}

export interface ParsedSeparatorQueueEntry {
  raw: string;
  orderNumber: number | null;
  displayName: string;
}

export function parseSeparatorQueueEntry(raw: unknown): ParsedSeparatorQueueEntry {
  const clean = normalizeSeparatorName(raw);
  if (!clean) {
    return { raw: '', orderNumber: null, displayName: '' };
  }
  const match = clean.match(/^(\d+)\s*(?:[-–—.)]\s*|\s+)(.+)$/);
  if (match) {
    const num = Number.parseInt(match[1], 10);
    const namePart = match[2].trim();
    if (Number.isFinite(num) && num >= 0 && namePart) {
      return { raw: clean, orderNumber: num, displayName: namePart };
    }
  }
  return { raw: clean, orderNumber: null, displayName: clean };
}

export function formatSeparatorWithNumber(orderNumber: number | null, name: string): string {
  const cleanName = normalizeSeparatorName(name);
  if (!cleanName) return '';
  if (orderNumber !== null && Number.isFinite(orderNumber) && orderNumber >= 1) {
    return normalizeSeparatorName(`${Math.floor(orderNumber)} - ${cleanName}`);
  }
  return cleanName;
}

export function compareSeparatorsByQueueOrder(a: string, b: string): number {
  const pa = parseSeparatorQueueEntry(a);
  const pb = parseSeparatorQueueEntry(b);
  if (pa.orderNumber !== null && pb.orderNumber !== null) {
    if (pa.orderNumber !== pb.orderNumber) return pa.orderNumber - pb.orderNumber;
    return pa.displayName.localeCompare(pb.displayName, 'pt-BR', { numeric: true });
  }
  if (pa.orderNumber !== null) return -1;
  if (pb.orderNumber !== null) return 1;
  return pa.raw.localeCompare(pb.raw, 'pt-BR', { numeric: true });
}

export interface PreSeparatorQueueEntry {
  pedido: number;
  rowIndex: number;
  separador: string;
  position: number;
  isFilledWaiting: boolean;
}

export function sanitizeSeparatorDepartureTime(raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number.parseInt(m[1], 10);
  const min = Number.parseInt(m[2], 10);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return null;
  }
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

export function sanitizeSeparatorDepartures(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const parsedKey = parseSeparatorQueueEntry(k);
    const key = normalizeSeparatorName(parsedKey.displayName || k);
    const time = sanitizeSeparatorDepartureTime(v);
    if (!key || !time) continue;
    result[key] = time;
    count++;
    if (count >= 200) break;
  }
  return result;
}

export function getSaoPauloCurrentMinutes(date = new Date()): number {
  try {
    const parts = new Intl.DateTimeFormat('en-GB', {
      timeZone: 'America/Sao_Paulo',
      hour: '2-digit',
      minute: '2-digit',
      hour12: false
    }).formatToParts(date);
    const h = Number.parseInt(parts.find(p => p.type === 'hour')?.value || '', 10);
    const m = Number.parseInt(parts.find(p => p.type === 'minute')?.value || '', 10);
    if (Number.isFinite(h) && Number.isFinite(m)) {
      return (h % 24) * 60 + m;
    }
  } catch {
    // fallback to local time
  }
  return date.getHours() * 60 + date.getMinutes();
}

export function isSeparatorPastDeparture(
  rawNameOrDisplayName: string,
  departures?: Record<string, string>,
  nowMinutes?: number | null
): { past: boolean; time: string | null } {
  if (!departures) return { past: false, time: null };
  const parsed = parseSeparatorQueueEntry(rawNameOrDisplayName);
  const key = parsed.displayName || normalizeSeparatorName(rawNameOrDisplayName);
  const time = sanitizeSeparatorDepartureTime(departures[key]);
  if (!time) return { past: false, time: null };
  if (nowMinutes === undefined || nowMinutes === null || !Number.isFinite(nowMinutes)) {
    return { past: false, time };
  }
  const [hh, mm] = time.split(':').map(n => Number.parseInt(n, 10));
  const depMinutes = hh * 60 + mm;
  return { past: nowMinutes >= depMinutes, time };
}

export const sanitizeSeparatorEntries = sanitizeSeparatorDepartures;

export interface SeparatorShiftStatus {
  entryTime: string | null;
  departureTime: string | null;
  beforeEntry: boolean;
  pastDeparture: boolean;
  offShift: boolean;
}

export function getSeparatorShiftStatus(
  rawNameOrDisplayName: string,
  options?: {
    entries?: Record<string, string>;
    departures?: Record<string, string>;
    nowMinutes?: number | null;
  }
): SeparatorShiftStatus {
  const parsed = parseSeparatorQueueEntry(rawNameOrDisplayName);
  const key = parsed.displayName || normalizeSeparatorName(rawNameOrDisplayName);
  const entryTime = options?.entries ? sanitizeSeparatorDepartureTime(options.entries[key]) : null;
  const departureTime = options?.departures
    ? sanitizeSeparatorDepartureTime(options.departures[key])
    : null;
  const nowMinutes = options?.nowMinutes;

  if (nowMinutes === undefined || nowMinutes === null || !Number.isFinite(nowMinutes)) {
    return { entryTime, departureTime, beforeEntry: false, pastDeparture: false, offShift: false };
  }

  const toMins = (t: string) => {
    const [hh, mm] = t.split(':').map(n => Number.parseInt(n, 10));
    return hh * 60 + mm;
  };

  const entryMins = entryTime ? toMins(entryTime) : null;
  const depMins = departureTime ? toMins(departureTime) : null;

  if (entryMins !== null && depMins !== null) {
    if (entryMins < depMins) {
      const beforeEntry = nowMinutes < entryMins;
      const pastDeparture = nowMinutes >= depMins;
      return {
        entryTime,
        departureTime,
        beforeEntry,
        pastDeparture,
        offShift: beforeEntry || pastDeparture
      };
    }
    if (entryMins > depMins) {
      // Overnight shift (e.g., 22:00 -> 06:00)
      const active = nowMinutes >= entryMins || nowMinutes < depMins;
      return {
        entryTime,
        departureTime,
        beforeEntry: !active,
        pastDeparture: false,
        offShift: !active
      };
    }
  }

  const beforeEntry = entryMins !== null ? nowMinutes < entryMins : false;
  const pastDeparture = depMins !== null ? nowMinutes >= depMins : false;
  return {
    entryTime,
    departureTime,
    beforeEntry,
    pastDeparture,
    offShift: beforeEntry || pastDeparture
  };
}

export function sanitizeBlockedSeparatorsList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    const parsedKey = parseSeparatorQueueEntry(item);
    const key = normalizeSeparatorName(parsedKey.displayName || item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(key);
    if (result.length >= 200) break;
  }
  return result.sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true }));
}

export function isSeparatorBlocked(
  rawNameOrDisplayName: string,
  blockedSeparators?: string[]
): boolean {
  if (!blockedSeparators || blockedSeparators.length === 0) return false;
  const parsed = parseSeparatorQueueEntry(rawNameOrDisplayName);
  const key = parsed.displayName || normalizeSeparatorName(rawNameOrDisplayName);
  if (!key) return false;
  return blockedSeparators.includes(key);
}

export interface PreSeparatorQueueResult {
  numberedSeparators: string[];
  activeSeparators: string[];
  notStartedSeparators: string[];
  departedSeparators: string[];
  blockedSeparators: string[];
  busySeparators: string[];
  queue: string[];
  queueEntries: PreSeparatorQueueEntry[];
  lastAssignedSeparator: string | null;
}

export const PRE_SEPARATOR_QUEUE_LIMIT = 2;

export function computePreSeparatorQueue(
  rows: DailyOrderRow[],
  savedSeparators: string[],
  pendingRequests: OrderSeparatorRequest[] = [],
  options?: {
    separatorEntries?: Record<string, string>;
    separatorDepartures?: Record<string, string>;
    blockedSeparators?: string[];
    nowMinutes?: number | null;
  }
): PreSeparatorQueueResult {
  const orderedAll = sanitizeSeparatorsList(savedSeparators);
  const numberedSeparators = orderedAll.filter(
    sep => parseSeparatorQueueEntry(sep).orderNumber !== null
  );

  if (numberedSeparators.length === 0) {
    return {
      numberedSeparators: [],
      activeSeparators: [],
      notStartedSeparators: [],
      departedSeparators: [],
      blockedSeparators: [],
      busySeparators: [],
      queue: [],
      queueEntries: [],
      lastAssignedSeparator: null
    };
  }

  const entries = options?.separatorEntries;
  const departures = options?.separatorDepartures;
  const blockedKeySet = new Set(sanitizeBlockedSeparatorsList(options?.blockedSeparators));
  const nowMinutes = options?.nowMinutes ?? null;
  const notStartedSeparators: string[] = [];
  const departedSeparators: string[] = [];
  const blockedList: string[] = [];
  const activeSeparators: string[] = [];
  for (const sep of numberedSeparators) {
    const parsedSep = parseSeparatorQueueEntry(sep);
    const sepKey = parsedSep.displayName || sep;
    if (blockedKeySet.has(sepKey)) {
      blockedList.push(sep);
      continue;
    }
    const shift = getSeparatorShiftStatus(sep, { entries, departures, nowMinutes });
    if (shift.beforeEntry) {
      notStartedSeparators.push(sep);
    } else if (shift.pastDeparture) {
      departedSeparators.push(sep);
    } else {
      activeSeparators.push(sep);
    }
  }
  const offShiftSet = new Set([...notStartedSeparators, ...departedSeparators, ...blockedList]);

  const numberedSet = new Set(numberedSeparators);
  // Map unique unnumbered displayName -> numbered raw name (for seamless transition after numbering)
  const uniqueDisplayNameMap = new Map<string, string>();
  const displayNameCounts = new Map<string, number>();
  for (const sep of numberedSeparators) {
    const { displayName } = parseSeparatorQueueEntry(sep);
    displayNameCounts.set(displayName, (displayNameCounts.get(displayName) || 0) + 1);
  }
  for (const sep of numberedSeparators) {
    const { displayName } = parseSeparatorQueueEntry(sep);
    if (displayNameCounts.get(displayName) === 1) {
      uniqueDisplayNameMap.set(displayName, sep);
    }
  }

  const resolveNumbered = (rawName: string): string | null => {
    const norm = normalizeSeparatorName(rawName);
    if (!norm) return null;
    if (numberedSet.has(norm)) return norm;
    const parsed = parseSeparatorQueueEntry(norm);
    if (parsed.displayName && uniqueDisplayNameMap.has(parsed.displayName)) {
      return uniqueDisplayNameMap.get(parsed.displayName) || null;
    }
    return null;
  };

  // Busy = separator currently assigned to an order that is NOT marked as separado yet,
  // OR has a pending public separation request waiting for ADM approval.
  const busySet = new Set<string>();
  let lastAssignedSeparator: string | null = null;
  const pendingPedidoSet = new Set<number>();

  for (const reqItem of pendingRequests) {
    if (reqItem.status !== 'pendente') continue;
    const row = rows[reqItem.pedido - 1];
    if (!row || !row.cliente.trim() || row.separador.trim()) continue;
    pendingPedidoSet.add(reqItem.pedido);
    const resolved = resolveNumbered(reqItem.separador);
    if (resolved) busySet.add(resolved);
  }

  // Track each separator's last assigned row index (FIFO/LRU fair rotation).
  // Separators who have not separated yet stay at the front (index -1, ordered 1, 2, 3...),
  // and anyone who finishes or is manually assigned moves behind those still waiting.
  const baseOrderIndex = new Map<string, number>();
  numberedSeparators.forEach((sep, idx) => {
    baseOrderIndex.set(sep, idx);
  });
  const lastAssignedIndexMap = new Map<string, number>();

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    const normSep = normalizeSeparatorName(row.separador);
    if (!normSep) continue;
    const resolved = resolveNumbered(normSep);
    if (!resolved) continue;
    lastAssignedSeparator = resolved;
    lastAssignedIndexMap.set(resolved, i);
    if (!row.separado) {
      busySet.add(resolved);
    }
  }

  // Only eligible (within entry/departure shift window & not currently busy) separators enter the queue.
  // Order: never assigned (-1) first in 1, 2, 3... order, then least-recently-assigned first.
  // When only 1 separator remains available, queue naturally contains just that 1.
  const queue = numberedSeparators
    .filter(sep => !offShiftSet.has(sep) && !busySet.has(sep))
    .sort((a, b) => {
      const lastA = lastAssignedIndexMap.has(a) ? lastAssignedIndexMap.get(a)! : -1;
      const lastB = lastAssignedIndexMap.has(b) ? lastAssignedIndexMap.get(b)! : -1;
      if (lastA !== lastB) return lastA - lastB;
      return (baseOrderIndex.get(a) ?? 0) - (baseOrderIndex.get(b) ?? 0);
    })
    .slice(0, PRE_SEPARATOR_QUEUE_LIMIT);

  const queueEntries: PreSeparatorQueueEntry[] = [];
  if (queue.length > 0) {
    const targetIndices: Array<{ rowIndex: number; isFilledWaiting: boolean }> = [];
    // 1. First prioritize filled orders ready for separation (not being typed, no separator, no pending request)
    for (let i = 0; i < rows.length && targetIndices.length < queue.length; i++) {
      const r = rows[i];
      if (
        r.cliente.trim() !== '' &&
        r.separador.trim() === '' &&
        !r.digitando &&
        !pendingPedidoSet.has(r.pedido)
      ) {
        targetIndices.push({ rowIndex: i, isFilledWaiting: true });
      }
    }
    // 2. Then use the next empty order slots right after
    for (let i = 0; i < rows.length && targetIndices.length < queue.length; i++) {
      const r = rows[i];
      if (
        r.cliente.trim() === '' &&
        r.separador.trim() === '' &&
        String(r.obs ?? '').trim() === ''
      ) {
        targetIndices.push({ rowIndex: i, isFilledWaiting: false });
      }
    }

    targetIndices.forEach((target, pos) => {
      const row = rows[target.rowIndex];
      if (!row || !queue[pos]) return;
      queueEntries.push({
        pedido: row.pedido,
        rowIndex: target.rowIndex,
        separador: queue[pos],
        position: pos + 1,
        isFilledWaiting: target.isFilledWaiting
      });
    });
  }

  return {
    numberedSeparators,
    activeSeparators,
    notStartedSeparators,
    departedSeparators,
    blockedSeparators: blockedList,
    busySeparators: Array.from(busySet),
    queue,
    queueEntries,
    lastAssignedSeparator
  };
}

export function autoAssignQueueToRows(
  rows: DailyOrderRow[],
  savedSeparators: string[],
  pendingRequests: OrderSeparatorRequest[] = [],
  options?: {
    separatorEntries?: Record<string, string>;
    separatorDepartures?: Record<string, string>;
    blockedSeparators?: string[];
    nowMinutes?: number | null;
    excludeRowIndices?: number[];
  }
): { rows: DailyOrderRow[]; changedIndices: number[]; assignments: Array<{ index: number; pedido: number; separador: string }> } {
  const excludedSet = new Set(options?.excludeRowIndices || []);
  const pendingPedidoSet = new Set<number>();
  for (const reqItem of pendingRequests) {
    if (reqItem.status !== 'pendente') continue;
    const row = rows[reqItem.pedido - 1];
    if (!row || !row.cliente.trim() || row.separador.trim()) continue;
    pendingPedidoSet.add(reqItem.pedido);
  }

  let nextRows = rows.map(r => ({ ...r }));
  const changedIndices: number[] = [];
  const assignments: Array<{ index: number; pedido: number; separador: string }> = [];

  for (let pass = 0; pass < nextRows.length; pass++) {
    const q = computePreSeparatorQueue(nextRows, savedSeparators, pendingRequests, options);
    const nextSep = q.queue[0];
    if (!nextSep) break;

    const targetIdx = nextRows.findIndex(
      (r, idx) =>
        !excludedSet.has(idx) &&
        r.cliente.trim() !== '' &&
        r.separador.trim() === '' &&
        !r.digitando &&
        !r.separado &&
        !pendingPedidoSet.has(r.pedido)
    );
    if (targetIdx === -1) break;

    nextRows[targetIdx] = {
      ...nextRows[targetIdx],
      separador: nextSep,
      separado: false
    };
    changedIndices.push(targetIdx);
    assignments.push({
      index: targetIdx,
      pedido: nextRows[targetIdx].pedido,
      separador: nextSep
    });
  }

  return {
    rows: changedIndices.length > 0 ? nextRows : rows,
    changedIndices,
    assignments
  };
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
  return result.sort(compareSeparatorsByQueueOrder);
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

function saveLocalEntries(map: Record<string, string>): void {
  try {
    localStorage.setItem(LOCAL_ENTRIES_KEY, JSON.stringify(sanitizeSeparatorDepartures(map)));
  } catch {
    // ignore storage errors
  }
}

function readLocalEntries(): Record<string, string> {
  try {
    const raw = localStorage.getItem(LOCAL_ENTRIES_KEY);
    if (!raw) return {};
    return sanitizeSeparatorDepartures(JSON.parse(raw));
  } catch {
    return {};
  }
}

function saveLocalDepartures(map: Record<string, string>): void {
  try {
    localStorage.setItem(LOCAL_DEPARTURES_KEY, JSON.stringify(sanitizeSeparatorDepartures(map)));
  } catch {
    // ignore storage errors
  }
}

function readLocalDepartures(): Record<string, string> {
  try {
    const raw = localStorage.getItem(LOCAL_DEPARTURES_KEY);
    if (!raw) return {};
    return sanitizeSeparatorDepartures(JSON.parse(raw));
  } catch {
    return {};
  }
}

function saveLocalBlocked(list: string[]): void {
  try {
    localStorage.setItem(LOCAL_BLOCKED_KEY, JSON.stringify(sanitizeBlockedSeparatorsList(list)));
  } catch {
    // ignore storage errors
  }
}

function readLocalBlocked(): string[] {
  try {
    const raw = localStorage.getItem(LOCAL_BLOCKED_KEY);
    if (!raw) return [];
    return sanitizeBlockedSeparatorsList(JSON.parse(raw));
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
    const historyId =
      typeof obj.historyId === 'string' && obj.historyId.trim() ? obj.historyId.trim() : undefined;
    const id = makeOrderRequestId(dateKey, pedido);
    byId.set(historyId ? `h:${historyId}:${pedido}` : id, {
      id,
      dateKey,
      ...(historyId ? { historyId } : {}),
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
    const pendingToUpdateCliente = reqs.filter(r => {
      if (r.status !== 'pendente') return false;
      const row = data.rows[r.pedido - 1];
      const nextCliente = String(row?.cliente ?? '').slice(0, 140).toUpperCase().trim();
      return Boolean(nextCliente && !row.separador.trim() && r.cliente !== nextCliente);
    });
    for (const reqItem of pendingToUpdateCliente) {
      const nextCliente = String(data.rows[reqItem.pedido - 1]?.cliente ?? '').slice(0, 140).toUpperCase().trim();
      await updateDoc(doc(db, REQUESTS_COLLECTION, reqItem.id), {
        cliente: nextCliente,
        updatedAt: serverTimestamp()
      }).catch(() => undefined);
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
    const historyId =
      typeof obj.historyId === 'string' && obj.historyId.trim() ? obj.historyId.trim() : undefined;
    const id = makeOrderRequestId(dateKey, pedido);
    byId.set(historyId ? `h:${historyId}:${pedido}` : id, {
      id,
      dateKey,
      ...(historyId ? { historyId } : {}),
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
  separatorEntries?: Record<string, string>;
  separatorDepartures?: Record<string, string>;
  blockedSeparators?: string[];
  requests?: OrderSeparatorRequest[];
  shortageNotes?: OrderShortageNote[];
  latestArchived?: DailyOrderHistoryRecord | null;
  activeOpenHistory?: DailyOrderHistoryRecord | null;
  archivedRequests?: OrderSeparatorRequest[];
  archivedShortageNotes?: OrderShortageNote[];
}> {
  const todayKey = getSaoPauloDateKey();
  const forceRefresh = Boolean(options?.forceRefresh);

  if (!forceRefresh) {
    const cached = memGet<{
      data: DailyOrderControlData;
      rolledOverFrom: string | null;
      separators?: string[];
      separatorEntries?: Record<string, string>;
      separatorDepartures?: Record<string, string>;
      blockedSeparators?: string[];
      requests?: OrderSeparatorRequest[];
      shortageNotes?: OrderShortageNote[];
      latestArchived?: DailyOrderHistoryRecord | null;
      activeOpenHistory?: DailyOrderHistoryRecord | null;
      archivedRequests?: OrderSeparatorRequest[];
      archivedShortageNotes?: OrderShortageNote[];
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
              ...(json.data.updatedBy ? { updatedBy: String(json.data.updatedBy) } : {}),
              ...(json.data.status === 'aberto' || json.data.status === 'concluido'
                ? { status: json.data.status }
                : {})
            };
            rolledOverFrom = json.rolledOverFrom || null;

            let separators: string[] | undefined;
            if (Array.isArray(json.separators)) {
              const serverSeps = sanitizeSeparatorsList(json.separators);
              if (serverSeps.length > 0) {
                separators = serverSeps;
                saveLocalSeparators(separators);
                memSet(MEM_ORDER_SEPARATORS_KEY, separators, CACHE_TTL.ORDER_SEPARATORS_MS);
              }
            }

            let separatorEntries: Record<string, string> | undefined;
            if (json.separatorEntries && typeof json.separatorEntries === 'object') {
              const serverEntries = sanitizeSeparatorDepartures(json.separatorEntries);
              if (Object.keys(serverEntries).length > 0) {
                separatorEntries = serverEntries;
                saveLocalEntries(separatorEntries);
                memSet(MEM_ORDER_ENTRIES_KEY, separatorEntries, CACHE_TTL.ORDER_SEPARATORS_MS);
              }
            }

            let separatorDepartures: Record<string, string> | undefined;
            if (json.separatorDepartures && typeof json.separatorDepartures === 'object') {
              const serverDeps = sanitizeSeparatorDepartures(json.separatorDepartures);
              if (Object.keys(serverDeps).length > 0) {
                separatorDepartures = serverDeps;
                saveLocalDepartures(separatorDepartures);
                memSet(MEM_ORDER_DEPARTURES_KEY, separatorDepartures, CACHE_TTL.ORDER_SEPARATORS_MS);
              }
            }

            let blockedSeparators: string[] | undefined;
            if (Array.isArray(json.blockedSeparators)) {
              blockedSeparators = sanitizeBlockedSeparatorsList(json.blockedSeparators);
              saveLocalBlocked(blockedSeparators);
              memSet(MEM_ORDER_BLOCKED_KEY, blockedSeparators, CACHE_TTL.ORDER_SEPARATORS_MS);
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

            const latestArchived = normalizeHistoryRecord(json.latestArchived);
            const activeOpenHistory = normalizeHistoryRecord(json.activeOpenHistory);
            const exposedArchived = activeOpenHistory || latestArchived;
            const archivedRequests = exposedArchived && Array.isArray(json.archivedRequests)
              ? sanitizeOrderRequestsList(json.archivedRequests, exposedArchived.dateKey)
              : [];
            const archivedShortageNotes = exposedArchived && Array.isArray(json.archivedShortageNotes)
              ? sanitizeOrderShortageNotesList(json.archivedShortageNotes, exposedArchived.dateKey)
              : [];
            saveLocalPublicArchived({
              latestArchived,
              activeOpenHistory,
              archivedRequests,
              archivedShortageNotes
            });

            // Safety recovery: if the local Express server started with an empty or stale/partial sheet
            // (e.g. missing or outdated .data file), check Firestore for a more complete sheet for the same day.
            try {
              const fsSnap = await getDoc(doc(db, CURRENT_DOC_COLLECTION, CURRENT_DOC_ID));
              if (fsSnap.exists()) {
                const fsRaw = fsSnap.data() as Partial<DailyOrderControlData>;
                const fsKey = String(fsRaw?.dateKey || '').trim();
                const fsRows = normalizeDailyOrderRows(fsRaw?.rows);
                const fsNota = String(fsRaw?.notaAnterior ?? '');
                const fsHasContent = hasDailyOrderContent({ notaAnterior: fsNota, rows: fsRows });
                const serverHasContent = hasDailyOrderContent(normalized);
                const fsFilled = countFilledDailyOrderRows(fsRows);
                const serverFilled = countFilledDailyOrderRows(normalized.rows);
                const fsUpdatedAt = String(fsRaw?.updatedAt || '');
                const shouldRecoverFromFirestore =
                  fsKey === normalized.dateKey &&
                  fsHasContent &&
                  (!serverHasContent ||
                    (fsFilled > serverFilled && fsUpdatedAt >= normalized.updatedAt));
                if (shouldRecoverFromFirestore) {
                  normalized.notaAnterior = fsNota;
                  normalized.rows = fsRows;
                  normalized.updatedAt = fsUpdatedAt || normalized.updatedAt;
                  if (fsRaw?.updatedBy) normalized.updatedBy = String(fsRaw.updatedBy);
                  if (fsRaw?.status === 'aberto' || fsRaw?.status === 'concluido') {
                    normalized.status = fsRaw.status;
                  }
                  // Also recover Firestore requests/shortage notes/separators if server returned none
                  if (!requests || requests.length === 0) {
                    const fsReqs = await fetchFirestoreRequestsForDate(fsKey).catch(() => []);
                    if (fsReqs.length > 0) {
                      requests = fsReqs;
                      saveLocalRequests(requests, fsKey);
                      memSet(MEM_ORDER_REQUESTS_KEY, requests, CACHE_TTL.ORDER_CONTROL_MS);
                    }
                  }
                      if (!shortageNotes || shortageNotes.length === 0) {
                        const fsNotes = await fetchFirestoreShortageNotesForDate(fsKey).catch(() => []);
                        if (fsNotes.length > 0) {
                          shortageNotes = fsNotes;
                          saveLocalShortageNotes(shortageNotes, fsKey);
                          memSet(MEM_ORDER_SHORTAGE_NOTES_KEY, shortageNotes, CACHE_TTL.ORDER_CONTROL_MS);
                        }
                      }
                    // Best-effort hydrate local Express server so subsequent reads/edits don't start blank
                    if (options?.isAdmin) {
                      const hydrateToken = await getIdTokenOrNull();
                      if (hydrateToken) {
                        void tryProxyFetch('/api/order-control', {
                          method: 'PUT',
                          headers: {
                            'Content-Type': 'application/json',
                            Authorization: `Bearer ${hydrateToken}`
                          },
                          body: JSON.stringify({
                            dateKey: normalized.dateKey,
                            notaAnterior: normalized.notaAnterior,
                            rows: normalized.rows,
                            ...(normalized.status ? { status: normalized.status } : {})
                          })
                        }).catch(() => undefined);
                      }
                    }
                }
              }
            } catch {
              // Non-blocking fallback if Firestore cannot be reached
            }

            // Always recover saved separators / shift times / block list from Firestore if server returned empty
            if (
              !separators ||
              separators.length === 0 ||
              !separatorEntries ||
              !separatorDepartures
            ) {
              try {
                const sepSnap = await getDoc(doc(db, CURRENT_DOC_COLLECTION, SEPARATORS_DOC_ID));
                if (sepSnap.exists()) {
                  const rawSep = sepSnap.data() as {
                    names?: unknown;
                    entryTimes?: unknown;
                    departureTimes?: unknown;
                    blockedNames?: unknown;
                  };
                  if ((!separators || separators.length === 0) && Array.isArray(rawSep?.names)) {
                    const fsSeps = sanitizeSeparatorsList(rawSep.names);
                    if (fsSeps.length > 0) {
                      separators = fsSeps;
                      saveLocalSeparators(separators);
                      memSet(MEM_ORDER_SEPARATORS_KEY, separators, CACHE_TTL.ORDER_SEPARATORS_MS);
                    }
                  }
                  if (!separatorEntries && rawSep?.entryTimes && typeof rawSep.entryTimes === 'object') {
                    const fsEntries = sanitizeSeparatorDepartures(rawSep.entryTimes);
                    separatorEntries = fsEntries;
                    saveLocalEntries(fsEntries);
                    memSet(MEM_ORDER_ENTRIES_KEY, fsEntries, CACHE_TTL.ORDER_SEPARATORS_MS);
                  }
                  if (!separatorDepartures && rawSep?.departureTimes && typeof rawSep.departureTimes === 'object') {
                    const fsDeps = sanitizeSeparatorDepartures(rawSep.departureTimes);
                    separatorDepartures = fsDeps;
                    saveLocalDepartures(fsDeps);
                    memSet(MEM_ORDER_DEPARTURES_KEY, fsDeps, CACHE_TTL.ORDER_SEPARATORS_MS);
                  }
                  if (
                    (!blockedSeparators || blockedSeparators.length === 0) &&
                    Array.isArray(rawSep?.blockedNames)
                  ) {
                    const fsBlocked = sanitizeBlockedSeparatorsList(rawSep.blockedNames);
                    if (fsBlocked.length > 0 || blockedSeparators === undefined) {
                      blockedSeparators = fsBlocked;
                      saveLocalBlocked(fsBlocked);
                      memSet(MEM_ORDER_BLOCKED_KEY, fsBlocked, CACHE_TTL.ORDER_SEPARATORS_MS);
                    }
                  }
                }
              } catch {
                // Non-blocking fallback
              }
            }

            saveLocalCurrent(normalized);

            // Keep Firestore mirror synced on rollover when ADM opens/logs in
            if (rolledOverFrom) {
              const fsRolled = await syncRolloverToFirestoreIfAdmin(Boolean(options?.isAdmin), todayKey);
              if (!rolledOverFrom && fsRolled) rolledOverFrom = fsRolled;
              if (options?.isAdmin) {
                void mirrorPublicArchivedToFirestoreIfAdmin(latestArchived, activeOpenHistory);
              }
            }

            const result = {
              data: normalized,
              rolledOverFrom,
              separators,
              separatorEntries,
              separatorDepartures,
              blockedSeparators,
              requests,
              shortageNotes,
              latestArchived,
              activeOpenHistory,
              archivedRequests,
              archivedShortageNotes
            };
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

        const [snap, sepSnap, pubArchSnap, fsRequests, fsShortageNotes] = await Promise.all([
          getDoc(doc(db, CURRENT_DOC_COLLECTION, CURRENT_DOC_ID)),
          getDoc(doc(db, CURRENT_DOC_COLLECTION, SEPARATORS_DOC_ID)).catch(() => null),
          getDoc(doc(db, CURRENT_DOC_COLLECTION, PUBLIC_ARCHIVED_DOC_ID)).catch(() => null),
          fetchFirestoreRequestsForDate(todayKey),
          fetchFirestoreShortageNotesForDate(todayKey)
        ]);

        let separators: string[] | undefined;
        let separatorEntries: Record<string, string> | undefined;
        let separatorDepartures: Record<string, string> | undefined;
        let blockedSeparators: string[] | undefined;
        if (sepSnap && sepSnap.exists()) {
          const rawSep = sepSnap.data() as {
            names?: unknown;
            entryTimes?: unknown;
            departureTimes?: unknown;
            blockedNames?: unknown;
          };
          if (Array.isArray(rawSep?.names)) {
            separators = sanitizeSeparatorsList(rawSep.names);
            saveLocalSeparators(separators);
            memSet(MEM_ORDER_SEPARATORS_KEY, separators, CACHE_TTL.ORDER_SEPARATORS_MS);
          }
          if (rawSep?.entryTimes && typeof rawSep.entryTimes === 'object') {
            separatorEntries = sanitizeSeparatorDepartures(rawSep.entryTimes);
            saveLocalEntries(separatorEntries);
            memSet(MEM_ORDER_ENTRIES_KEY, separatorEntries, CACHE_TTL.ORDER_SEPARATORS_MS);
          }
          if (rawSep?.departureTimes && typeof rawSep.departureTimes === 'object') {
            separatorDepartures = sanitizeSeparatorDepartures(rawSep.departureTimes);
            saveLocalDepartures(separatorDepartures);
            memSet(MEM_ORDER_DEPARTURES_KEY, separatorDepartures, CACHE_TTL.ORDER_SEPARATORS_MS);
          }
          if (Array.isArray(rawSep?.blockedNames)) {
            blockedSeparators = sanitizeBlockedSeparatorsList(rawSep.blockedNames);
            saveLocalBlocked(blockedSeparators);
            memSet(MEM_ORDER_BLOCKED_KEY, blockedSeparators, CACHE_TTL.ORDER_SEPARATORS_MS);
          }
        }

        let latestArchived: DailyOrderHistoryRecord | null = null;
        let activeOpenHistory: DailyOrderHistoryRecord | null = null;
        let archivedRequests: OrderSeparatorRequest[] = [];
        let archivedShortageNotes: OrderShortageNote[] = [];
        if (pubArchSnap && pubArchSnap.exists()) {
          const rawArch = pubArchSnap.data() as {
            latestArchived?: unknown;
            activeOpenHistory?: unknown;
          };
          latestArchived = normalizeHistoryRecord(rawArch?.latestArchived);
          activeOpenHistory = normalizeHistoryRecord(rawArch?.activeOpenHistory);
          const exposed = activeOpenHistory || latestArchived;
          if (exposed?.dateKey) {
            const [aReqs, aNotes] = await Promise.all([
              fetchFirestoreRequestsForDate(exposed.dateKey),
              fetchFirestoreShortageNotesForDate(exposed.dateKey)
            ]);
            archivedRequests = aReqs;
            archivedShortageNotes = aNotes;
          }
          saveLocalPublicArchived({
            latestArchived,
            activeOpenHistory,
            archivedRequests,
            archivedShortageNotes
          });
        } else {
          const cachedArch = readLocalPublicArchived();
          latestArchived = cachedArch.latestArchived;
          activeOpenHistory = cachedArch.activeOpenHistory;
          archivedRequests = cachedArch.archivedRequests || [];
          archivedShortageNotes = cachedArch.archivedShortageNotes || [];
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
              ...(raw?.updatedBy ? { updatedBy: String(raw.updatedBy) } : {}),
              ...(raw?.status === 'aberto' || raw?.status === 'concluido'
                ? { status: raw.status }
                : {})
            };
            saveLocalCurrent(data);
            return {
              data,
              rolledOverFrom,
              separators,
              separatorEntries,
              separatorDepartures,
              blockedSeparators,
              requests: fsRequests,
              shortageNotes: fsShortageNotes,
              latestArchived,
              activeOpenHistory,
              archivedRequests,
              archivedShortageNotes
            };
          } else {
            // Day changed on read-only static host
            const blank = createBlankDailyOrderData(todayKey);
            saveLocalCurrent(blank);
            saveLocalRequests([], todayKey);
            saveLocalShortageNotes([], todayKey);
            return {
              data: blank,
              rolledOverFrom: fsKey,
              separators,
              separatorEntries,
              separatorDepartures,
              blockedSeparators,
              requests: [],
              shortageNotes: [],
              latestArchived,
              activeOpenHistory,
              archivedRequests,
              archivedShortageNotes
            };
          }
        }
      } catch {
        // Fall through to local cache
      }

      // 3. Fallback: localStorage with rollover check
      const local = readLocalCurrent();
      const localSeps = readLocalSeparators();
      const localEntries = readLocalEntries();
      const localDeps = readLocalDepartures();
      const localBlocked = readLocalBlocked();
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
            separatorEntries: localEntries,
            separatorDepartures: localDeps,
            blockedSeparators: localBlocked,
            requests: [],
            shortageNotes: []
          };
        }
        return {
          data: local,
          rolledOverFrom: null,
          separators: localSeps,
          separatorEntries: localEntries,
          separatorDepartures: localDeps,
          blockedSeparators: localBlocked,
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
        separatorEntries: localEntries,
        separatorDepartures: localDeps,
        blockedSeparators: localBlocked,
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
  status?: OrderSheetStatus;
  patch?: OrderControlPatch;
}): Promise<{ data: DailyOrderControlData; rolledOverFrom?: string | null; conflictRollover?: boolean }> {
  const token = await getIdTokenOrNull();
  if (!token) {
    throw new Error('Sessão administrativa necessária para salvar alterações.');
  }

  // Protection against accidental blank overwrites: never let an empty sheet overwrite
  // a populated same-day sheet in Firestore (except explicit single-row deletion of the last row,
  // or the dedicated "Arquivar e Limpar" flow which bypasses saveCurrentOrderControl).
  const isSingleRowClear = payload.patch?.type === 'clear_row';
  const payloadHasContent = hasDailyOrderContent({
    notaAnterior: payload.notaAnterior,
    rows: payload.rows
  });
  if (!payloadHasContent) {
    try {
      const existingSnap = await getDoc(doc(db, CURRENT_DOC_COLLECTION, CURRENT_DOC_ID));
      if (existingSnap.exists()) {
        const fsRaw = existingSnap.data() as Partial<DailyOrderControlData>;
        const fsKey = String(fsRaw?.dateKey || '').trim();
        const fsRows = normalizeDailyOrderRows(fsRaw?.rows);
        const fsNota = String(fsRaw?.notaAnterior ?? '');
        if (fsKey === payload.dateKey && hasDailyOrderContent({ notaAnterior: fsNota, rows: fsRows })) {
          const fsFilled = countFilledDailyOrderRows(fsRows);
          const allowLastRowClear = isSingleRowClear && fsFilled <= 1 && !fsNota.trim();
          if (!allowLastRowClear) {
            throw new Error(
              `Salvamento vazio bloqueado: a planilha de hoje já possui ${fsFilled} pedido(s) preenchido(s) no banco. Recarregue a página para sincronizar ou use "Arquivar e Limpar".`
            );
          }
        }
      }
    } catch (guardErr: any) {
      if (String(guardErr?.message || '').includes('Salvamento vazio bloqueado')) {
        throw guardErr;
      }
    }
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
        ...(payload.status ? { status: payload.status } : {}),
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

      if (res.status === 409 && json?.code === 'EMPTY_OVERWRITE_BLOCKED') {
        throw new Error(
          json?.error ||
            'Salvamento vazio bloqueado: a planilha atual já possui pedidos preenchidos. Use "Arquivar e Limpar" para zerar.'
        );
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
          ...(json.data.updatedBy ? { updatedBy: String(json.data.updatedBy) } : {}),
          ...(json.data.status === 'aberto' || json.data.status === 'concluido'
            ? { status: json.data.status }
            : {})
        };
        saveLocalCurrent(serverSaved);
      }
      if (Array.isArray(json?.requests) && serverSaved) {
        const syncedServerReqs = sanitizeOrderRequestsList(json.requests, serverSaved.dateKey);
        saveLocalRequests(syncedServerReqs, serverSaved.dateKey);
        memSet(MEM_ORDER_REQUESTS_KEY, syncedServerReqs, CACHE_TTL.ORDER_CONTROL_MS);
      }
      if (Array.isArray(json?.shortageNotes) && serverSaved) {
        const syncedServerNotes = sanitizeOrderShortageNotesList(json.shortageNotes, serverSaved.dateKey);
        saveLocalShortageNotes(syncedServerNotes, serverSaved.dateKey);
        memSet(MEM_ORDER_SHORTAGE_NOTES_KEY, syncedServerNotes, CACHE_TTL.ORDER_CONTROL_MS);
      }
    }
  } catch (err: any) {
    // Only fall back to Firestore if server endpoint itself was unreachable (network error / 404 on static host)
    const msg = String(err?.message || '');
    if (
      msg.includes('administradores') ||
      msg.includes('Sessão') ||
      msg.includes('DAY_ROLLED_OVER') ||
      msg.includes('Salvamento vazio bloqueado')
    ) {
      throw err;
    }
  }

  const hasExplicitClearInPatch = (p?: OrderControlPatch): boolean => {
    if (!p) return false;
    const ops: OrderControlPatchOp[] = p.type === 'batch' ? p.ops : [p];
    return ops.some(op => {
      if (op.type === 'clear_row') return true;
      if (op.type === 'nota' && !String(op.notaAnterior ?? '').trim()) return true;
      if (op.type === 'row') {
        if ('cliente' in op.fields && !String(op.fields.cliente ?? '').trim()) return true;
        if ('separador' in op.fields && !String(op.fields.separador ?? '').trim()) return true;
        if ('obs' in op.fields && !String(op.fields.obs ?? '').trim()) return true;
      }
      return false;
    });
  };
  const isOrderRowEmpty = (r?: DailyOrderRow): boolean =>
    !r || (!r.cliente.trim() && !r.separador.trim() && !String(r.obs ?? '').trim());
  const normalizedPayloadRows = normalizeDailyOrderRows(payload.rows);
  const payloadFilledCount = countFilledDailyOrderRows(normalizedPayloadRows);
  const explicitClearPatch = hasExplicitClearInPatch(payload.patch);

  // Guard against a stale/restarted server returning a wiped or partial sheet after a non-clear patch
  let serverDroppedData = false;
  if (serverSaved && payload.patch && !explicitClearPatch && payloadHasContent) {
    const serverFilledCount = countFilledDailyOrderRows(serverSaved.rows);
    const ops: OrderControlPatchOp[] =
      payload.patch.type === 'batch' ? payload.patch.ops : [payload.patch];
    const lostPatchedRow = ops.some(
      op =>
        op.type === 'row' &&
        op.index >= 0 &&
        op.index < normalizedPayloadRows.length &&
        !isOrderRowEmpty(normalizedPayloadRows[op.index]) &&
        isOrderRowEmpty(serverSaved!.rows[op.index])
    );
    if (serverFilledCount < payloadFilledCount || lostPatchedRow) {
      serverDroppedData = true;
      serverSaved = null;
    }
  }

  const todayKey = getSaoPauloDateKey();
  const updaterEmail = auth.currentUser?.email ? String(auth.currentUser.email) : '';
  let effectiveData: DailyOrderControlData;

  if (serverSaved) {
    effectiveData = serverSaved;
  } else if (payload.patch) {
    const clientBaseData: DailyOrderControlData = {
      dateKey: todayKey,
      dateLabel: formatPtBrDateFromKey(todayKey),
      notaAnterior: String(payload.notaAnterior ?? '').toUpperCase(),
      rows: normalizedPayloadRows,
      updatedAt: new Date().toISOString(),
      ...(updaterEmail ? { updatedBy: updaterEmail } : {}),
      ...(payload.status === 'aberto' || payload.status === 'concluido'
        ? { status: payload.status }
        : {})
    };
    let baseData: DailyOrderControlData = clientBaseData;
    if (!serverDroppedData) {
      try {
        const snap = await getDoc(doc(db, CURRENT_DOC_COLLECTION, CURRENT_DOC_ID));
        if (snap.exists()) {
          const raw = snap.data() as Partial<DailyOrderControlData>;
          if (String(raw?.dateKey || '') === todayKey) {
            const fsBase: DailyOrderControlData = {
              dateKey: todayKey,
              dateLabel: String(raw?.dateLabel || formatPtBrDateFromKey(todayKey)),
              notaAnterior: String(raw?.notaAnterior ?? ''),
              rows: normalizeDailyOrderRows(raw?.rows),
              updatedAt: String(raw?.updatedAt || new Date().toISOString()),
              ...(raw?.status === 'aberto' || raw?.status === 'concluido'
                ? { status: raw.status }
                : {})
            };
            // Only prefer Firestore as patch base if it is populated and not missing rows present in client
            if (
              hasDailyOrderContent(fsBase) &&
              (explicitClearPatch || countFilledDailyOrderRows(fsBase.rows) >= payloadFilledCount)
            ) {
              const ops: OrderControlPatchOp[] =
                payload.patch.type === 'batch' ? payload.patch.ops : [payload.patch];
              const hydratedRows = fsBase.rows.map((row, idx) => {
                const targetedByFlagPatch = ops.some(op => op.type === 'row' && op.index === idx);
                if (
                  targetedByFlagPatch &&
                  !explicitClearPatch &&
                  isOrderRowEmpty(row) &&
                  !isOrderRowEmpty(normalizedPayloadRows[idx])
                ) {
                  return { ...normalizedPayloadRows[idx] };
                }
                return row;
              });
              baseData = { ...fsBase, rows: hydratedRows };
            }
          }
        }
      } catch {
        // fall back to payload base
      }
    }
    const patched = applyOrderControlPatch(baseData, payload.patch);
    effectiveData = {
      ...patched,
      updatedAt: new Date().toISOString(),
      ...(updaterEmail ? { updatedBy: updaterEmail } : {})
    };
    // Re-hydrate the stale Express server with the full reconciled sheet so subsequent edits stay in sync
    if (serverDroppedData) {
      void tryProxyFetch('/api/order-control', {
        method: 'PUT',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({
          dateKey: effectiveData.dateKey,
          notaAnterior: effectiveData.notaAnterior,
          rows: effectiveData.rows,
          ...(effectiveData.status ? { status: effectiveData.status } : {})
        })
      }).catch(() => undefined);
    }
  } else {
    effectiveData = {
      dateKey: todayKey,
      dateLabel: formatPtBrDateFromKey(todayKey),
      notaAnterior: String(payload.notaAnterior ?? '').toUpperCase(),
      rows: normalizedPayloadRows,
      updatedAt: new Date().toISOString(),
      ...(updaterEmail ? { updatedBy: updaterEmail } : {}),
      ...(payload.status === 'aberto' || payload.status === 'concluido'
        ? { status: payload.status }
        : {})
    };
  }

  // Persist to Firestore: required when Express backend is unavailable so public viewers see ADM edits;
  // best-effort mirror when Express server already saved the canonical copy.
  // Final guard: never overwrite a populated Firestore same-day document with an empty effectiveData
  // (e.g. if the Express server returned a blank state because its local .data file was empty).
  try {
    if (!hasDailyOrderContent(effectiveData)) {
      const existingSnap = await getDoc(doc(db, CURRENT_DOC_COLLECTION, CURRENT_DOC_ID));
      if (existingSnap.exists()) {
        const fsRaw = existingSnap.data() as Partial<DailyOrderControlData>;
        const fsKey = String(fsRaw?.dateKey || '').trim();
        const fsRows = normalizeDailyOrderRows(fsRaw?.rows);
        const fsNota = String(fsRaw?.notaAnterior ?? '');
        if (fsKey === effectiveData.dateKey && hasDailyOrderContent({ notaAnterior: fsNota, rows: fsRows })) {
          const fsFilled = countFilledDailyOrderRows(fsRows);
          const allowLastRowClear = isSingleRowClear && fsFilled <= 1 && !fsNota.trim();
          if (!allowLastRowClear) {
            throw new Error(
              `Salvamento vazio bloqueado: a planilha de hoje já possui ${fsFilled} pedido(s) preenchido(s) no banco. Recarregue a página para sincronizar.`
            );
          }
        }
      }
    }
    await setDoc(doc(db, CURRENT_DOC_COLLECTION, CURRENT_DOC_ID), effectiveData);
    await clearStaleFirestoreRequestsIfAdmin(effectiveData);
    await clearStaleFirestoreShortageNotesIfAdmin(effectiveData);
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg.includes('Salvamento vazio bloqueado')) {
      throw err;
    }
    if (!serverSaved) {
      const code = String(err?.code || '');
      if (code === 'permission-denied') {
        throw new Error(
          'Permissão negada ao salvar alterações no banco público. Verifique as regras do Firebase e tente novamente.'
        );
      }
      throw new Error('Não foi possível salvar as alterações para a página pública. Tente novamente.');
    }
  }

  const nextLocalRequests = syncClienteIntoRequests(
    readLocalRequests(effectiveData.dateKey).filter(r => {
      if (r.status !== 'pendente') return true;
      const row = effectiveData.rows[r.pedido - 1];
      return Boolean(row && row.cliente.trim() && !row.separador.trim());
    }),
    effectiveData.rows
  );
  saveLocalRequests(nextLocalRequests, effectiveData.dateKey);
  memSet(MEM_ORDER_REQUESTS_KEY, nextLocalRequests, CACHE_TTL.ORDER_CONTROL_MS);

  const nextLocalShortageNotes = syncClienteIntoShortageNotes(
    readLocalShortageNotes(effectiveData.dateKey).filter(n => {
      const row = effectiveData.rows[n.pedido - 1];
      return Boolean(row && row.cliente.trim());
    }),
    effectiveData.rows
  );
  saveLocalShortageNotes(nextLocalShortageNotes, effectiveData.dateKey);
  memSet(MEM_ORDER_SHORTAGE_NOTES_KEY, nextLocalShortageNotes, CACHE_TTL.ORDER_CONTROL_MS);

  saveLocalCurrent(effectiveData);
  writeMemCurrentPreservingMeta({
    data: effectiveData,
    rolledOverFrom: null,
    requests: nextLocalRequests,
    shortageNotes: nextLocalShortageNotes
  });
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
  latestArchived?: DailyOrderHistoryRecord | null;
  activeOpenHistory?: DailyOrderHistoryRecord | null;
  archivedRequests?: OrderSeparatorRequest[];
  archivedShortageNotes?: OrderShortageNote[];
}> {
  const token = await getIdTokenOrNull();
  if (!token) {
    throw new Error('Sessão administrativa necessária.');
  }

  let serverResult: {
    data: DailyOrderControlData;
    history: DailyOrderHistoryRecord[];
    latestArchived?: DailyOrderHistoryRecord | null;
    activeOpenHistory?: DailyOrderHistoryRecord | null;
    archivedRequests?: OrderSeparatorRequest[];
    archivedShortageNotes?: OrderShortageNote[];
  } | null = null;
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
        const latestArchived = normalizeHistoryRecord(json.latestArchived);
        const activeOpenHistory = normalizeHistoryRecord(json.activeOpenHistory);
        const exposed = activeOpenHistory || latestArchived;
        const archivedRequests =
          exposed && Array.isArray(json.archivedRequests)
            ? sanitizeOrderRequestsList(json.archivedRequests, exposed.dateKey)
            : [];
        const archivedShortageNotes =
          exposed && Array.isArray(json.archivedShortageNotes)
            ? sanitizeOrderShortageNotesList(json.archivedShortageNotes, exposed.dateKey)
            : [];
        serverResult = {
          data: {
            ...json.data,
            rows: normalizeDailyOrderRows(json.data.rows)
          },
          history: Array.isArray(json.history) ? json.history : [],
          latestArchived,
          activeOpenHistory,
          archivedRequests,
          archivedShortageNotes
        };
        saveLocalCurrent(serverResult.data);
        saveLocalHistory(serverResult.history);
        saveLocalPublicArchived({
          latestArchived,
          activeOpenHistory,
          archivedRequests,
          archivedShortageNotes
        });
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
          filledCount: countFilledDailyOrderRows(prevRows),
          status: prev.status === 'aberto' ? 'aberto' : 'concluido'
        };
        archivedEntry = entry;
        await setDoc(doc(db, HISTORY_COLLECTION, entryId), entry);
      }
    }
    const blank = createBlankDailyOrderData(getSaoPauloDateKey());
    await setDoc(currentRef, blank);
    if (serverResult) {
      void mirrorPublicArchivedToFirestoreIfAdmin(
        serverResult.latestArchived ?? null,
        serverResult.activeOpenHistory ?? null
      );
    } else if (archivedEntry) {
      void mirrorPublicArchivedToFirestoreIfAdmin(
        archivedEntry,
        archivedEntry.status === 'aberto' ? archivedEntry : null
      );
    }
  } catch {
    // non-blocking
  }

  if (serverResult) {
    notifyOrderControlBroadcast({
      data: serverResult.data,
      latestArchived: serverResult.latestArchived,
      activeOpenHistory: serverResult.activeOpenHistory,
      archivedRequests: serverResult.archivedRequests,
      archivedShortageNotes: serverResult.archivedShortageNotes
    });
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
        filledCount: countFilledDailyOrderRows(localPrev.rows),
        status: localPrev.status === 'aberto' ? 'aberto' : 'concluido'
      };
    }
  }

  const nextLocalHistory = archivedEntry
    ? [archivedEntry, ...readLocalHistory().filter(h => h.id !== archivedEntry!.id)]
    : readLocalHistory();
  saveLocalHistory(nextLocalHistory);

  const latestArchived = nextLocalHistory[0] || null;
  const activeOpenHistory = nextLocalHistory.find(h => h.status === 'aberto') || null;
  saveLocalPublicArchived({ latestArchived, activeOpenHistory });

  const blank = createBlankDailyOrderData(getSaoPauloDateKey());
  saveLocalCurrent(blank);
  saveLocalRequests([], blank.dateKey);
  saveLocalShortageNotes([], blank.dateKey);
  memDelete(MEM_ORDER_CURRENT_KEY);
  memDelete(MEM_ORDER_HISTORY_KEY);
  memSet(MEM_ORDER_REQUESTS_KEY, [], CACHE_TTL.ORDER_CONTROL_MS);
  memSet(MEM_ORDER_SHORTAGE_NOTES_KEY, [], CACHE_TTL.ORDER_CONTROL_MS);
  notifyOrderControlBroadcast({
    data: blank,
    requests: [],
    shortageNotes: [],
    latestArchived,
    activeOpenHistory
  });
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
          query(collection(db, HISTORY_COLLECTION), orderBy('archivedAt', 'desc'), limit(400))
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
  dateKey?: string;
  dateLabel?: string;
  status?: OrderSheetStatus;
  fallbackRecord?: DailyOrderHistoryRecord;
}): Promise<{
  item: DailyOrderHistoryRecord;
  history: DailyOrderHistoryRecord[];
  latestArchived?: DailyOrderHistoryRecord | null;
  activeOpenHistory?: DailyOrderHistoryRecord | null;
  archivedRequests?: OrderSeparatorRequest[];
  archivedShortageNotes?: OrderShortageNote[];
}> {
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
  const baseRecord =
    payload.fallbackRecord || readLocalHistory().find(h => h.id === targetId);
  const nextDateKey =
    payload.dateKey && /^\d{4}-\d{2}-\d{2}$/.test(payload.dateKey)
      ? payload.dateKey
      : String(baseRecord?.dateKey || targetId.split('_')[0] || getSaoPauloDateKey());
  const nextDateLabel = payload.dateLabel?.trim()
    ? payload.dateLabel.trim().slice(0, 40)
    : nextDateKey !== baseRecord?.dateKey
    ? formatPtBrDateFromKey(nextDateKey)
    : String(baseRecord?.dateLabel || formatPtBrDateFromKey(nextDateKey));
  const nextStatus: OrderSheetStatus =
    payload.status === 'aberto' || payload.status === 'concluido'
      ? payload.status
      : baseRecord?.status === 'aberto'
      ? 'aberto'
      : 'concluido';

  let serverItem: DailyOrderHistoryRecord | null = null;
  let serverHistory: DailyOrderHistoryRecord[] | null = null;
  let serverLatestArchived: DailyOrderHistoryRecord | null | undefined;
  let serverActiveOpenHistory: DailyOrderHistoryRecord | null | undefined;
  let serverArchivedRequests: OrderSeparatorRequest[] | undefined;
  let serverArchivedShortageNotes: OrderShortageNote[] | undefined;

  try {
    const res = await tryProxyFetch(`/api/order-control/history/${encodeURIComponent(targetId)}`, {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        notaAnterior: normalizedNota,
        rows: normalizedRows,
        dateKey: nextDateKey,
        dateLabel: nextDateLabel,
        status: nextStatus
      })
    });

    if (res) {
      const json = await res.json().catch(() => ({}));
      if (res.status === 401 || res.status === 403) {
        throw new Error(json?.error || 'Permissão administrativa necessária.');
      }
      if (res.ok && json?.item) {
        serverItem = normalizeHistoryRecord(json.item);
        if (Array.isArray(json.history)) {
          serverHistory = json.history
            .map((h: DailyOrderHistoryRecord) => normalizeHistoryRecord(h))
            .filter(Boolean) as DailyOrderHistoryRecord[];
        }
        serverLatestArchived = normalizeHistoryRecord(json.latestArchived);
        serverActiveOpenHistory = normalizeHistoryRecord(json.activeOpenHistory);
        const exposedAfter = serverActiveOpenHistory || serverLatestArchived;
        if (exposedAfter && Array.isArray(json.archivedRequests)) {
          serverArchivedRequests = sanitizeOrderRequestsList(json.archivedRequests, exposedAfter.dateKey);
        }
        if (exposedAfter && Array.isArray(json.archivedShortageNotes)) {
          serverArchivedShortageNotes = sanitizeOrderShortageNotesList(
            json.archivedShortageNotes,
            exposedAfter.dateKey
          );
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

  const effectiveItem: DailyOrderHistoryRecord = serverItem || {
    ...(baseRecord || {
      id: targetId,
      dateKey: nextDateKey,
      dateLabel: nextDateLabel,
      archivedAt: nowIso
    }),
    id: targetId,
    dateKey: nextDateKey,
    dateLabel: nextDateLabel,
    notaAnterior: normalizedNota,
    rows: normalizedRows,
    status: nextStatus,
    filledCount: countFilledDailyOrderRows(normalizedRows),
    updatedAt: nowIso,
    ...(updaterEmail ? { updatedBy: updaterEmail } : {})
  };

  // Persist to Firestore: required when backend API is unavailable so public viewers see archived edits
  try {
    await setDoc(doc(db, HISTORY_COLLECTION, targetId), effectiveItem, { merge: true });
  } catch (err: any) {
    if (!serverItem) {
      const code = String(err?.code || '');
      if (code === 'permission-denied') {
        throw new Error(
          'Permissão negada ao atualizar a planilha arquivada no banco. Verifique as regras do Firebase.'
        );
      }
      throw new Error('Não foi possível salvar as alterações da planilha arquivada. Tente novamente.');
    }
  }

  const nextHistory: DailyOrderHistoryRecord[] = (
    serverHistory ||
    readLocalHistory().map(h =>
      h.id === targetId
        ? effectiveItem
        : nextStatus === 'aberto' && h.status === 'aberto'
        ? { ...h, status: 'concluido' as const }
        : h
    )
  ).sort((a, b) =>
    String(b.archivedAt || b.dateKey).localeCompare(String(a.archivedAt || a.dateKey))
  );

  if (!nextHistory.some(h => h.id === targetId)) {
    nextHistory.unshift(effectiveItem);
  }

  const latestArchived =
    serverLatestArchived !== undefined ? serverLatestArchived : nextHistory[0] || null;
  const activeOpenHistory =
    serverActiveOpenHistory !== undefined
      ? serverActiveOpenHistory
      : nextHistory.find(h => h.status === 'aberto') || null;
  const exposed = activeOpenHistory || latestArchived;
  const isExposedTarget = Boolean(
    latestArchived?.id === targetId || activeOpenHistory?.id === targetId
  );

  const prevArch = readLocalPublicArchived();
  const nextArchivedRequests = serverArchivedRequests
    ? serverArchivedRequests
    : exposed?.id === targetId && Array.isArray(prevArch.archivedRequests)
    ? syncClienteIntoRequests(prevArch.archivedRequests, effectiveItem.rows)
    : prevArch.archivedRequests;
  const nextArchivedShortageNotes = serverArchivedShortageNotes
    ? serverArchivedShortageNotes
    : exposed?.id === targetId && Array.isArray(prevArch.archivedShortageNotes)
    ? syncClienteIntoShortageNotes(prevArch.archivedShortageNotes, effectiveItem.rows)
    : prevArch.archivedShortageNotes;

  saveLocalHistory(nextHistory);
  memSet(MEM_ORDER_HISTORY_KEY, nextHistory, CACHE_TTL.ORDER_HISTORY_MS);
  saveLocalPublicArchived({
    ...prevArch,
    latestArchived,
    activeOpenHistory,
    ...(nextArchivedRequests ? { archivedRequests: nextArchivedRequests } : {}),
    ...(nextArchivedShortageNotes ? { archivedShortageNotes: nextArchivedShortageNotes } : {})
  });
  await mirrorPublicArchivedToFirestoreIfAdmin(
    latestArchived,
    activeOpenHistory,
    !serverItem && isExposedTarget
  );
  notifyOrderControlBroadcast({
    latestArchived,
    activeOpenHistory,
    ...(nextArchivedRequests ? { archivedRequests: nextArchivedRequests } : {}),
    ...(nextArchivedShortageNotes ? { archivedShortageNotes: nextArchivedShortageNotes } : {})
  });

  return {
    item: effectiveItem,
    history: nextHistory,
    latestArchived,
    activeOpenHistory,
    ...(nextArchivedRequests ? { archivedRequests: nextArchivedRequests } : {}),
    ...(nextArchivedShortageNotes ? { archivedShortageNotes: nextArchivedShortageNotes } : {})
  };
}

export async function setOrderControlHistoryStatus(payload: {
  id: string;
  status: OrderSheetStatus;
  fallbackRecord?: DailyOrderHistoryRecord;
}): Promise<{
  item: DailyOrderHistoryRecord;
  history: DailyOrderHistoryRecord[];
  latestArchived: DailyOrderHistoryRecord | null;
  activeOpenHistory: DailyOrderHistoryRecord | null;
}> {
  const token = await getIdTokenOrNull();
  if (!token) {
    throw new Error('Sessão administrativa necessária para alterar o status da planilha.');
  }

  const targetId = String(payload.id || '').trim();
  const nextStatus: OrderSheetStatus = payload.status === 'aberto' ? 'aberto' : 'concluido';
  let serverItem: DailyOrderHistoryRecord | null = null;
  let serverHistory: DailyOrderHistoryRecord[] | null = null;
  let serverLatestArchived: DailyOrderHistoryRecord | null | undefined;
  let serverActiveOpenHistory: DailyOrderHistoryRecord | null | undefined;

  try {
    const res = await tryProxyFetch(
      `/api/order-control/history/${encodeURIComponent(targetId)}/status`,
      {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`
        },
        body: JSON.stringify({ status: nextStatus })
      }
    );
    if (res) {
      const json = await res.json().catch(() => ({}));
      if (res.status === 401 || res.status === 403) {
        throw new Error(json?.error || 'Permissão administrativa necessária.');
      }
      if (res.ok && json?.item) {
        serverItem = normalizeHistoryRecord(json.item);
        if (Array.isArray(json.history)) {
          serverHistory = json.history
            .map((h: DailyOrderHistoryRecord) => normalizeHistoryRecord(h))
            .filter(Boolean) as DailyOrderHistoryRecord[];
        }
        serverLatestArchived = normalizeHistoryRecord(json.latestArchived);
        serverActiveOpenHistory = normalizeHistoryRecord(json.activeOpenHistory);
      }
    }
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg.includes('administradores') || msg.includes('Permissão') || msg.includes('Sessão')) {
      throw err;
    }
  }

  const baseRecord =
    payload.fallbackRecord || readLocalHistory().find(h => h.id === targetId);
  if (!serverItem && !baseRecord) {
    throw new Error('Registro não encontrado no histórico.');
  }

  const effectiveItem: DailyOrderHistoryRecord = serverItem || {
    ...baseRecord!,
    status: nextStatus,
    updatedAt: new Date().toISOString(),
    ...(auth.currentUser?.email ? { updatedBy: String(auth.currentUser.email) } : {})
  };

  try {
    await setDoc(doc(db, HISTORY_COLLECTION, targetId), { status: nextStatus, updatedAt: effectiveItem.updatedAt }, { merge: true });
  } catch {
    // non-blocking
  }

  const nextHistory: DailyOrderHistoryRecord[] = (
    serverHistory ||
    readLocalHistory().map(h =>
      h.id === targetId
        ? effectiveItem
        : nextStatus === 'aberto' && h.status === 'aberto'
        ? { ...h, status: 'concluido' as const }
        : h
    )
  ).sort((a, b) =>
    String(b.archivedAt || b.dateKey).localeCompare(String(a.archivedAt || a.dateKey))
  );

  const latestArchived =
    serverLatestArchived !== undefined ? serverLatestArchived : nextHistory[0] || null;
  const activeOpenHistory =
    serverActiveOpenHistory !== undefined
      ? serverActiveOpenHistory
      : nextHistory.find(h => h.status === 'aberto') || null;

  saveLocalHistory(nextHistory);
  memSet(MEM_ORDER_HISTORY_KEY, nextHistory, CACHE_TTL.ORDER_HISTORY_MS);
  const prevArch = readLocalPublicArchived();
  saveLocalPublicArchived({ ...prevArch, latestArchived, activeOpenHistory });
  await mirrorPublicArchivedToFirestoreIfAdmin(latestArchived, activeOpenHistory, !serverItem);
  notifyOrderControlBroadcast({ latestArchived, activeOpenHistory });

  return { item: effectiveItem, history: nextHistory, latestArchived, activeOpenHistory };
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
  prioridade?: boolean;
  digitando?: boolean;
  obs?: string;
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
  const isDigitando = Boolean(payload.digitando);
  const cleanSep = isDigitando ? '' : String(payload.separador ?? '').trim().toUpperCase();
  const isPriority = Boolean(payload.prioridade);
  const cleanObs = String(payload.obs ?? '').trim().toUpperCase().slice(0, 120);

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
        separador: cleanSep,
        prioridade: isPriority,
        digitando: isDigitando,
        obs: cleanObs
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
          ...(json.data.updatedBy ? { updatedBy: String(json.data.updatedBy) } : {}),
          ...(json.data.status === 'aberto' || json.data.status === 'concluido'
            ? { status: json.data.status }
            : {})
        };

        try {
          await setDoc(doc(db, CURRENT_DOC_COLLECTION, CURRENT_DOC_ID), normalizedData);
        } catch {
          // non-blocking Firestore mirror
        }
        saveLocalCurrent(normalizedData);
        writeMemCurrentPreservingMeta({
          data: normalizedData,
          rolledOverFrom: null
        });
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
    obs: cleanObs,
    prioridade: isPriority,
    separado: false,
    digitando: isDigitando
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
        if (json?.separatorEntries && typeof json.separatorEntries === 'object') {
          const cleanEntries = sanitizeSeparatorDepartures(json.separatorEntries);
          saveLocalEntries(cleanEntries);
          memSet(MEM_ORDER_ENTRIES_KEY, cleanEntries, CACHE_TTL.ORDER_SEPARATORS_MS);
        }
        if (json?.separatorDepartures && typeof json.separatorDepartures === 'object') {
          const cleanDeps = sanitizeSeparatorDepartures(json.separatorDepartures);
          saveLocalDepartures(cleanDeps);
          memSet(MEM_ORDER_DEPARTURES_KEY, cleanDeps, CACHE_TTL.ORDER_SEPARATORS_MS);
        }
        if (Array.isArray(json?.separators)) {
          const clean = sanitizeSeparatorsList(json.separators);
          if (clean.length > 0) {
            saveLocalSeparators(clean);
            memSet(MEM_ORDER_SEPARATORS_KEY, clean, CACHE_TTL.ORDER_SEPARATORS_MS);
            return clean;
          }
        }
      }
    } catch {
      // fallback to Firestore / local cache
    }

    // 2. Firestore mirror (orderControlDaily/separators)
    try {
      const snap = await getDoc(doc(db, CURRENT_DOC_COLLECTION, SEPARATORS_DOC_ID));
      if (snap.exists()) {
        const raw = snap.data() as {
          names?: unknown;
          entryTimes?: unknown;
          departureTimes?: unknown;
        };
        if (raw?.entryTimes && typeof raw.entryTimes === 'object') {
          const cleanEntries = sanitizeSeparatorDepartures(raw.entryTimes);
          saveLocalEntries(cleanEntries);
          memSet(MEM_ORDER_ENTRIES_KEY, cleanEntries, CACHE_TTL.ORDER_SEPARATORS_MS);
        }
        if (raw?.departureTimes && typeof raw.departureTimes === 'object') {
          const cleanDeps = sanitizeSeparatorDepartures(raw.departureTimes);
          saveLocalDepartures(cleanDeps);
          memSet(MEM_ORDER_DEPARTURES_KEY, cleanDeps, CACHE_TTL.ORDER_SEPARATORS_MS);
        }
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

export async function fetchSavedSeparatorDepartures(options?: {
  forceRefresh?: boolean;
}): Promise<Record<string, string>> {
  if (!options?.forceRefresh) {
    const cached = memGet<Record<string, string>>(MEM_ORDER_DEPARTURES_KEY);
    if (cached) return cached;
  }

  return withInFlight(MEM_ORDER_DEPARTURES_KEY, async () => {
    try {
      const res = await tryProxyFetch('/api/order-control/separators', {
        method: 'GET',
        cache: 'no-store'
      });
      if (res?.ok) {
        const json = await res.json();
        if (json?.separatorDepartures && typeof json.separatorDepartures === 'object') {
          const cleanDeps = sanitizeSeparatorDepartures(json.separatorDepartures);
          saveLocalDepartures(cleanDeps);
          memSet(MEM_ORDER_DEPARTURES_KEY, cleanDeps, CACHE_TTL.ORDER_SEPARATORS_MS);
          return cleanDeps;
        }
      }
    } catch {
      // fallback
    }

    try {
      const snap = await getDoc(doc(db, CURRENT_DOC_COLLECTION, SEPARATORS_DOC_ID));
      if (snap.exists()) {
        const raw = snap.data() as { departureTimes?: unknown };
        const cleanDeps = sanitizeSeparatorDepartures(raw?.departureTimes);
        saveLocalDepartures(cleanDeps);
        memSet(MEM_ORDER_DEPARTURES_KEY, cleanDeps, CACHE_TTL.ORDER_SEPARATORS_MS);
        return cleanDeps;
      }
    } catch {
      // fallback
    }

    const local = readLocalDepartures();
    memSet(MEM_ORDER_DEPARTURES_KEY, local, CACHE_TTL.ORDER_SEPARATORS_MS);
    return local;
  });
}

export async function fetchSavedSeparatorEntries(options?: {
  forceRefresh?: boolean;
}): Promise<Record<string, string>> {
  if (!options?.forceRefresh) {
    const cached = memGet<Record<string, string>>(MEM_ORDER_ENTRIES_KEY);
    if (cached) return cached;
  }

  return withInFlight(MEM_ORDER_ENTRIES_KEY, async () => {
    try {
      const res = await tryProxyFetch('/api/order-control/separators', {
        method: 'GET',
        cache: 'no-store'
      });
      if (res?.ok) {
        const json = await res.json();
        if (json?.separatorEntries && typeof json.separatorEntries === 'object') {
          const cleanEntries = sanitizeSeparatorDepartures(json.separatorEntries);
          saveLocalEntries(cleanEntries);
          memSet(MEM_ORDER_ENTRIES_KEY, cleanEntries, CACHE_TTL.ORDER_SEPARATORS_MS);
          return cleanEntries;
        }
      }
    } catch {
      // fallback
    }

    try {
      const snap = await getDoc(doc(db, CURRENT_DOC_COLLECTION, SEPARATORS_DOC_ID));
      if (snap.exists()) {
        const raw = snap.data() as { entryTimes?: unknown };
        const cleanEntries = sanitizeSeparatorDepartures(raw?.entryTimes);
        saveLocalEntries(cleanEntries);
        memSet(MEM_ORDER_ENTRIES_KEY, cleanEntries, CACHE_TTL.ORDER_SEPARATORS_MS);
        return cleanEntries;
      }
    } catch {
      // fallback
    }

    const local = readLocalEntries();
    memSet(MEM_ORDER_ENTRIES_KEY, local, CACHE_TTL.ORDER_SEPARATORS_MS);
    return local;
  });
}

export async function addSavedSeparator(
  name: string,
  departureTime?: string | null,
  entryTime?: string | null
): Promise<{
  separators: string[];
  separatorEntries: Record<string, string>;
  separatorDepartures: Record<string, string>;
  added: string;
}> {
  const token = await getIdTokenOrNull();
  if (!token) {
    throw new Error('Sessão administrativa necessária para cadastrar separador.');
  }

  const cleanName = normalizeSeparatorName(name);
  if (!cleanName) {
    throw new Error('Informe o nome do separador.');
  }
  const cleanEntryTime = sanitizeSeparatorDepartureTime(entryTime);
  const cleanDepTime = sanitizeSeparatorDepartureTime(departureTime);

  let serverList: string[] | null = null;
  let serverEntries: Record<string, string> | null = null;
  let serverDeps: Record<string, string> | null = null;
  let serverBlocked: string[] | null = null;
  try {
    const res = await tryProxyFetch('/api/order-control/separators', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        name: cleanName,
        entryTime: cleanEntryTime,
        departureTime: cleanDepTime
      })
    });
    if (res) {
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json?.error || 'Erro ao salvar separador.');
      }
      if (Array.isArray(json?.separators)) {
        serverList = sanitizeSeparatorsList(json.separators);
      }
      if (json?.separatorEntries && typeof json.separatorEntries === 'object') {
        serverEntries = sanitizeSeparatorDepartures(json.separatorEntries);
      }
      if (json?.separatorDepartures && typeof json.separatorDepartures === 'object') {
        serverDeps = sanitizeSeparatorDepartures(json.separatorDepartures);
      }
      if (Array.isArray(json?.blockedSeparators)) {
        serverBlocked = sanitizeBlockedSeparatorsList(json.blockedSeparators);
      }
    }
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg.includes('administradores') || msg.includes('Sessão') || msg.includes('Informe')) {
      throw err;
    }
  }

  const nextList = serverList ?? sanitizeSeparatorsList([...readLocalSeparators(), cleanName]);
  const key = parseSeparatorQueueEntry(cleanName).displayName || cleanName;
  const localEntries = { ...readLocalEntries() };
  if (cleanEntryTime) {
    localEntries[key] = cleanEntryTime;
  }
  const nextEntries = serverEntries ?? sanitizeSeparatorDepartures(localEntries);
  const localDeps = { ...readLocalDepartures() };
  if (cleanDepTime) {
    localDeps[key] = cleanDepTime;
  }
  const nextDeps = serverDeps ?? sanitizeSeparatorDepartures(localDeps);
  const nextBlocked =
    serverBlocked ??
    sanitizeBlockedSeparatorsList(memGet<string[]>(MEM_ORDER_BLOCKED_KEY) ?? readLocalBlocked());
  saveLocalSeparators(nextList);
  saveLocalEntries(nextEntries);
  saveLocalDepartures(nextDeps);
  saveLocalBlocked(nextBlocked);
  memSet(MEM_ORDER_SEPARATORS_KEY, nextList, CACHE_TTL.ORDER_SEPARATORS_MS);
  memSet(MEM_ORDER_ENTRIES_KEY, nextEntries, CACHE_TTL.ORDER_SEPARATORS_MS);
  memSet(MEM_ORDER_DEPARTURES_KEY, nextDeps, CACHE_TTL.ORDER_SEPARATORS_MS);
  memSet(MEM_ORDER_BLOCKED_KEY, nextBlocked, CACHE_TTL.ORDER_SEPARATORS_MS);
  memDelete(MEM_ORDER_CURRENT_KEY);

  try {
    await setDoc(
      doc(db, CURRENT_DOC_COLLECTION, SEPARATORS_DOC_ID),
      {
        names: nextList,
        entryTimes: nextEntries,
        departureTimes: nextDeps,
        blockedNames: nextBlocked,
        updatedAt: new Date().toISOString(),
        ...(auth.currentUser?.email ? { updatedBy: String(auth.currentUser.email) } : {})
      },
      { merge: true }
    );
  } catch {
    // non-blocking Firestore mirror
  }

  notifyOrderControlBroadcast({
    separators: nextList,
    separatorEntries: nextEntries,
    separatorDepartures: nextDeps,
    blockedSeparators: nextBlocked
  });
  return {
    separators: nextList,
    separatorEntries: nextEntries,
    separatorDepartures: nextDeps,
    added: cleanName
  };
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
  let serverEntries: Record<string, string> | null = null;
  let serverDeps: Record<string, string> | null = null;
  let serverBlocked: string[] | null = null;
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
      if (json?.separatorEntries && typeof json.separatorEntries === 'object') {
        serverEntries = sanitizeSeparatorDepartures(json.separatorEntries);
      }
      if (json?.separatorDepartures && typeof json.separatorDepartures === 'object') {
        serverDeps = sanitizeSeparatorDepartures(json.separatorDepartures);
      }
      if (Array.isArray(json?.blockedSeparators)) {
        serverBlocked = sanitizeBlockedSeparatorsList(json.blockedSeparators);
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
  const removedKey = parseSeparatorQueueEntry(cleanName).displayName || cleanName;
  const stillExists = nextList.some(
    s => (parseSeparatorQueueEntry(s).displayName || s) === removedKey
  );
  const localEntries = { ...readLocalEntries() };
  if (!stillExists && removedKey in localEntries) {
    delete localEntries[removedKey];
  }
  const nextEntries = serverEntries ?? sanitizeSeparatorDepartures(localEntries);
  const localDeps = { ...readLocalDepartures() };
  if (!stillExists && removedKey in localDeps) {
    delete localDeps[removedKey];
  }
  const nextDeps = serverDeps ?? sanitizeSeparatorDepartures(localDeps);
  const nextBlocked =
    serverBlocked ??
    sanitizeBlockedSeparatorsList(
      (memGet<string[]>(MEM_ORDER_BLOCKED_KEY) ?? readLocalBlocked()).filter(
        k => stillExists || k !== removedKey
      )
    );
  saveLocalSeparators(nextList);
  saveLocalEntries(nextEntries);
  saveLocalDepartures(nextDeps);
  saveLocalBlocked(nextBlocked);
  memSet(MEM_ORDER_SEPARATORS_KEY, nextList, CACHE_TTL.ORDER_SEPARATORS_MS);
  memSet(MEM_ORDER_ENTRIES_KEY, nextEntries, CACHE_TTL.ORDER_SEPARATORS_MS);
  memSet(MEM_ORDER_DEPARTURES_KEY, nextDeps, CACHE_TTL.ORDER_SEPARATORS_MS);
  memSet(MEM_ORDER_BLOCKED_KEY, nextBlocked, CACHE_TTL.ORDER_SEPARATORS_MS);
  memDelete(MEM_ORDER_CURRENT_KEY);

  try {
    await setDoc(
      doc(db, CURRENT_DOC_COLLECTION, SEPARATORS_DOC_ID),
      {
        names: nextList,
        entryTimes: nextEntries,
        departureTimes: nextDeps,
        blockedNames: nextBlocked,
        updatedAt: new Date().toISOString(),
        ...(auth.currentUser?.email ? { updatedBy: String(auth.currentUser.email) } : {})
      },
      { merge: true }
    );
  } catch {
    // non-blocking Firestore mirror
  }

  notifyOrderControlBroadcast({
    separators: nextList,
    separatorEntries: nextEntries,
    separatorDepartures: nextDeps,
    blockedSeparators: nextBlocked
  });
  return nextList;
}

export async function replaceSavedSeparators(
  separators: string[],
  separatorDepartures?: Record<string, string>,
  separatorEntries?: Record<string, string>,
  blockedSeparators?: string[]
): Promise<string[]> {
  const token = await getIdTokenOrNull();
  if (!token) {
    throw new Error('Sessão administrativa necessária para atualizar separadores.');
  }

  const sanitizedInput = sanitizeSeparatorsList(separators);
  const sanitizedEntriesInput =
    separatorEntries !== undefined
      ? sanitizeSeparatorDepartures(separatorEntries)
      : sanitizeSeparatorDepartures(memGet<Record<string, string>>(MEM_ORDER_ENTRIES_KEY) ?? readLocalEntries());
  const sanitizedDepsInput =
    separatorDepartures !== undefined
      ? sanitizeSeparatorDepartures(separatorDepartures)
      : sanitizeSeparatorDepartures(memGet<Record<string, string>>(MEM_ORDER_DEPARTURES_KEY) ?? readLocalDepartures());
  const sanitizedBlockedInput =
    blockedSeparators !== undefined
      ? sanitizeBlockedSeparatorsList(blockedSeparators)
      : sanitizeBlockedSeparatorsList(memGet<string[]>(MEM_ORDER_BLOCKED_KEY) ?? readLocalBlocked());
  let serverList: string[] | null = null;
  let serverEntries: Record<string, string> | null = null;
  let serverDeps: Record<string, string> | null = null;
  let serverBlocked: string[] | null = null;
  try {
    const res = await tryProxyFetch('/api/order-control/separators', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        separators: sanitizedInput,
        separatorEntries: sanitizedEntriesInput,
        separatorDepartures: sanitizedDepsInput,
        blockedSeparators: sanitizedBlockedInput
      })
    });
    if (res) {
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json?.error || 'Erro ao atualizar lista de separadores.');
      }
      if (Array.isArray(json?.separators)) {
        serverList = sanitizeSeparatorsList(json.separators);
      }
      if (json?.separatorEntries && typeof json.separatorEntries === 'object') {
        serverEntries = sanitizeSeparatorDepartures(json.separatorEntries);
      }
      if (json?.separatorDepartures && typeof json.separatorDepartures === 'object') {
        serverDeps = sanitizeSeparatorDepartures(json.separatorDepartures);
      }
      if (Array.isArray(json?.blockedSeparators)) {
        serverBlocked = sanitizeBlockedSeparatorsList(json.blockedSeparators);
      }
    }
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg.includes('administradores') || msg.includes('Sessão')) {
      throw err;
    }
  }

  const nextList = serverList ?? sanitizedInput;
  const nextEntries = serverEntries ?? sanitizedEntriesInput;
  const nextDeps = serverDeps ?? sanitizedDepsInput;
  const nextBlocked = serverBlocked ?? sanitizedBlockedInput;
  saveLocalSeparators(nextList);
  saveLocalEntries(nextEntries);
  saveLocalDepartures(nextDeps);
  saveLocalBlocked(nextBlocked);
  memSet(MEM_ORDER_SEPARATORS_KEY, nextList, CACHE_TTL.ORDER_SEPARATORS_MS);
  memSet(MEM_ORDER_ENTRIES_KEY, nextEntries, CACHE_TTL.ORDER_SEPARATORS_MS);
  memSet(MEM_ORDER_DEPARTURES_KEY, nextDeps, CACHE_TTL.ORDER_SEPARATORS_MS);
  memSet(MEM_ORDER_BLOCKED_KEY, nextBlocked, CACHE_TTL.ORDER_SEPARATORS_MS);
  memDelete(MEM_ORDER_CURRENT_KEY);

  try {
    await setDoc(
      doc(db, CURRENT_DOC_COLLECTION, SEPARATORS_DOC_ID),
      {
        names: nextList,
        entryTimes: nextEntries,
        departureTimes: nextDeps,
        blockedNames: nextBlocked,
        updatedAt: new Date().toISOString(),
        ...(auth.currentUser?.email ? { updatedBy: String(auth.currentUser.email) } : {})
      },
      { merge: true }
    );
  } catch {
    // non-blocking Firestore mirror
  }

  notifyOrderControlBroadcast({
    separators: nextList,
    separatorEntries: nextEntries,
    separatorDepartures: nextDeps,
    blockedSeparators: nextBlocked
  });
  return nextList;
}

export async function saveSeparatorEntries(
  entries: Record<string, string>
): Promise<Record<string, string>> {
  const token = await getIdTokenOrNull();
  if (!token) {
    throw new Error('Sessão administrativa necessária para atualizar horários de entrada.');
  }

  const cleanEntries = sanitizeSeparatorDepartures(entries);

  let serverEntries: Record<string, string> | null = null;
  try {
    const res = await tryProxyFetch('/api/order-control/separators', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        separatorEntries: cleanEntries
      })
    });
    if (res) {
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json?.error || 'Erro ao salvar horários de entrada.');
      }
      if (json?.separatorEntries && typeof json.separatorEntries === 'object') {
        serverEntries = sanitizeSeparatorDepartures(json.separatorEntries);
      }
    }
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg.includes('administradores') || msg.includes('Sessão')) {
      throw err;
    }
  }

  const nextEntries = serverEntries ?? cleanEntries;
  saveLocalEntries(nextEntries);
  memSet(MEM_ORDER_ENTRIES_KEY, nextEntries, CACHE_TTL.ORDER_SEPARATORS_MS);
  const cachedCurrentEntries = memGet<OrderCurrentMemCache>(MEM_ORDER_CURRENT_KEY);
  if (cachedCurrentEntries) {
    memSet(
      MEM_ORDER_CURRENT_KEY,
      { ...cachedCurrentEntries, separatorEntries: nextEntries },
      CACHE_TTL.ORDER_CONTROL_MS
    );
  }

  try {
    await setDoc(
      doc(db, CURRENT_DOC_COLLECTION, SEPARATORS_DOC_ID),
      {
        entryTimes: nextEntries,
        updatedAt: new Date().toISOString(),
        ...(auth.currentUser?.email ? { updatedBy: String(auth.currentUser.email) } : {})
      },
      { merge: true }
    );
  } catch {
    // non-blocking Firestore mirror
  }

  notifyOrderControlBroadcast({
    separatorEntries: nextEntries
  });
  return nextEntries;
}

export async function saveSeparatorDepartures(
  departures: Record<string, string>
): Promise<Record<string, string>> {
  const token = await getIdTokenOrNull();
  if (!token) {
    throw new Error('Sessão administrativa necessária para atualizar horários de saída.');
  }

  const cleanDeps = sanitizeSeparatorDepartures(departures);

  let serverDeps: Record<string, string> | null = null;
  try {
    const res = await tryProxyFetch('/api/order-control/separators', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        separatorDepartures: cleanDeps
      })
    });
    if (res) {
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json?.error || 'Erro ao salvar horários de saída.');
      }
      if (json?.separatorDepartures && typeof json.separatorDepartures === 'object') {
        serverDeps = sanitizeSeparatorDepartures(json.separatorDepartures);
      }
    }
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg.includes('administradores') || msg.includes('Sessão')) {
      throw err;
    }
  }

  const nextDeps = serverDeps ?? cleanDeps;
  saveLocalDepartures(nextDeps);
  memSet(MEM_ORDER_DEPARTURES_KEY, nextDeps, CACHE_TTL.ORDER_SEPARATORS_MS);
  const cachedCurrentDeps = memGet<OrderCurrentMemCache>(MEM_ORDER_CURRENT_KEY);
  if (cachedCurrentDeps) {
    memSet(
      MEM_ORDER_CURRENT_KEY,
      { ...cachedCurrentDeps, separatorDepartures: nextDeps },
      CACHE_TTL.ORDER_CONTROL_MS
    );
  }

  try {
    await setDoc(
      doc(db, CURRENT_DOC_COLLECTION, SEPARATORS_DOC_ID),
      {
        departureTimes: nextDeps,
        updatedAt: new Date().toISOString(),
        ...(auth.currentUser?.email ? { updatedBy: String(auth.currentUser.email) } : {})
      },
      { merge: true }
    );
  } catch {
    // non-blocking Firestore mirror
  }

  notifyOrderControlBroadcast({
    separatorDepartures: nextDeps
  });
  return nextDeps;
}

export async function fetchSavedBlockedSeparators(options?: {
  forceRefresh?: boolean;
}): Promise<string[]> {
  if (!options?.forceRefresh) {
    const cached = memGet<string[]>(MEM_ORDER_BLOCKED_KEY);
    if (cached) return cached;
  }

  return withInFlight(MEM_ORDER_BLOCKED_KEY, async () => {
    try {
      const res = await tryProxyFetch('/api/order-control/separators', {
        method: 'GET',
        cache: 'no-store'
      });
      if (res?.ok) {
        const json = await res.json();
        if (Array.isArray(json?.blockedSeparators)) {
          const clean = sanitizeBlockedSeparatorsList(json.blockedSeparators);
          saveLocalBlocked(clean);
          memSet(MEM_ORDER_BLOCKED_KEY, clean, CACHE_TTL.ORDER_SEPARATORS_MS);
          return clean;
        }
      }
    } catch {
      // fallback
    }

    try {
      const snap = await getDoc(doc(db, CURRENT_DOC_COLLECTION, SEPARATORS_DOC_ID));
      if (snap.exists()) {
        const raw = snap.data() as { blockedNames?: unknown };
        const clean = sanitizeBlockedSeparatorsList(raw?.blockedNames);
        saveLocalBlocked(clean);
        memSet(MEM_ORDER_BLOCKED_KEY, clean, CACHE_TTL.ORDER_SEPARATORS_MS);
        return clean;
      }
    } catch {
      // fallback
    }

    const local = readLocalBlocked();
    memSet(MEM_ORDER_BLOCKED_KEY, local, CACHE_TTL.ORDER_SEPARATORS_MS);
    return local;
  });
}

export async function saveBlockedSeparators(blocked: string[]): Promise<string[]> {
  const token = await getIdTokenOrNull();
  if (!token) {
    throw new Error('Sessão administrativa necessária para bloquear/desbloquear separadores.');
  }

  const cleanBlocked = sanitizeBlockedSeparatorsList(blocked);

  let serverBlocked: string[] | null = null;
  try {
    const res = await tryProxyFetch('/api/order-control/separators', {
      method: 'PUT',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`
      },
      body: JSON.stringify({
        blockedSeparators: cleanBlocked
      })
    });
    if (res) {
      const json = await res.json().catch(() => ({}));
      if (!res.ok) {
        throw new Error(json?.error || 'Erro ao atualizar bloqueio do separador.');
      }
      if (Array.isArray(json?.blockedSeparators)) {
        serverBlocked = sanitizeBlockedSeparatorsList(json.blockedSeparators);
      }
    }
  } catch (err: any) {
    const msg = String(err?.message || '');
    if (msg.includes('administradores') || msg.includes('Sessão')) {
      throw err;
    }
  }

  const nextBlocked = serverBlocked ?? cleanBlocked;
  saveLocalBlocked(nextBlocked);
  memSet(MEM_ORDER_BLOCKED_KEY, nextBlocked, CACHE_TTL.ORDER_SEPARATORS_MS);
  const cachedCurrentBlocked = memGet<OrderCurrentMemCache>(MEM_ORDER_CURRENT_KEY);
  if (cachedCurrentBlocked) {
    memSet(
      MEM_ORDER_CURRENT_KEY,
      { ...cachedCurrentBlocked, blockedSeparators: nextBlocked },
      CACHE_TTL.ORDER_CONTROL_MS
    );
  }

  try {
    await setDoc(
      doc(db, CURRENT_DOC_COLLECTION, SEPARATORS_DOC_ID),
      {
        blockedNames: nextBlocked,
        updatedAt: new Date().toISOString(),
        ...(auth.currentUser?.email ? { updatedBy: String(auth.currentUser.email) } : {})
      },
      { merge: true }
    );
  } catch {
    // non-blocking Firestore mirror
  }

  notifyOrderControlBroadcast({
    blockedSeparators: nextBlocked
  });
  return nextBlocked;
}

export async function requestOrderSeparation(payload: {
  dateKey: string;
  historyId?: string;
  pedido: number;
  cliente: string;
  separador: string;
}): Promise<{ request: OrderSeparatorRequest; requests: OrderSeparatorRequest[] }> {
  const todayKey = payload.dateKey || getSaoPauloDateKey();
  const historyId = payload.historyId ? String(payload.historyId).trim() : '';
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
        ...(historyId ? { historyId } : {}),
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
      msg.includes('bloqueado') ||
      msg.includes('já foi separado') ||
      msg.includes('em digitação') ||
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
    ...(historyId ? { historyId } : {}),
    pedido,
    cliente: cleanCliente,
    separador: cleanSep,
    status: 'pendente',
    requestedAt: nowIso,
    updatedAt: nowIso
  };

  if (historyId) {
    const prevArch = readLocalPublicArchived();
    const baseList = prevArch.archivedRequests || [];
    const nextList = serverList
      ? serverList
      : sanitizeOrderRequestsList(
          [
            ...baseList.filter(
              r => !(r.id === reqId && (r.historyId || historyId) === historyId)
            ),
            effectiveReq
          ],
          todayKey
        );
    if (serverReq || fsSynced) {
      saveLocalPublicArchived({ ...prevArch, archivedRequests: nextList });
      notifyOrderControlBroadcast({ archivedRequests: nextList });
    }
    return { request: effectiveReq, requests: nextList };
  }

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
  historyId?: string;
  pedido: number;
}): Promise<{ requests: OrderSeparatorRequest[] }> {
  const todayKey = payload.dateKey || getSaoPauloDateKey();
  const historyId = payload.historyId ? String(payload.historyId).trim() : '';
  const pedido = Number(payload.pedido);
  if (!Number.isInteger(pedido) || pedido < 1 || pedido > 60) {
    throw new Error('Número do pedido inválido.');
  }

  let serverList: OrderSeparatorRequest[] | null = null;
  try {
    const res = await tryProxyFetch('/api/order-control/separator-request/cancel', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pedido, ...(historyId ? { historyId } : {}) })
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
  if (historyId) {
    const prevArch = readLocalPublicArchived();
    const baseList = prevArch.archivedRequests || [];
    const nextList = serverList
      ? serverList
      : baseList.map(r =>
          r.id === reqId &&
          (!r.historyId || r.historyId === historyId) &&
          r.status === 'pendente'
            ? { ...r, status: 'cancelado' as const, updatedAt: nowIso }
            : r
        );
    saveLocalPublicArchived({ ...prevArch, archivedRequests: nextList });
    notifyOrderControlBroadcast({ archivedRequests: nextList });
    return { requests: nextList };
  }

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
  historyId?: string;
  acceptAll?: boolean;
  currentData: DailyOrderControlData;
  requests: OrderSeparatorRequest[];
}): Promise<{
  data: DailyOrderControlData;
  historyItem?: DailyOrderHistoryRecord | null;
  requests: OrderSeparatorRequest[];
  resolvedCount: number;
}> {
  const token = await getIdTokenOrNull();
  if (!token) {
    throw new Error('Sessão administrativa necessária para aceitar ou recusar solicitações.');
  }

  const todayKey = payload.currentData.dateKey || getSaoPauloDateKey();
  const historyId = payload.historyId ? String(payload.historyId).trim() : '';
  let serverData: DailyOrderControlData | null = null;
  let serverHistoryItem: DailyOrderHistoryRecord | null = null;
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
        ...(historyId ? { historyId } : {}),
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
          ...(json.data.updatedBy ? { updatedBy: String(json.data.updatedBy) } : {}),
          ...(json.data.status === 'aberto' || json.data.status === 'concluido'
            ? { status: json.data.status }
            : {})
        };
      }
      if (json?.historyItem) {
        serverHistoryItem = normalizeHistoryRecord(json.historyItem);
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
        separador: normalizeSeparatorName(t.separador),
        separado: false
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

  // Archived sheet resolution MUST NEVER overwrite today's orderControlDaily/current!
  if (historyId) {
    const baseHist =
      serverHistoryItem ||
      normalizeHistoryRecord(payload.currentData) ||
      readLocalHistory().find(h => h.id === historyId) ||
      null;
    const effectiveHistoryItem: DailyOrderHistoryRecord | null = serverHistoryItem
      ? serverHistoryItem
      : baseHist
      ? {
          ...baseHist,
          id: historyId,
          rows: changedData ? nextRows : baseHist.rows,
          filledCount: countFilledDailyOrderRows(changedData ? nextRows : baseHist.rows),
          updatedAt: changedData ? nowIso : baseHist.updatedAt,
          ...(changedData && updaterEmail ? { updatedBy: updaterEmail } : {})
        }
      : null;

    try {
      if (effectiveHistoryItem && (changedData || serverHistoryItem)) {
        await setDoc(doc(db, HISTORY_COLLECTION, historyId), effectiveHistoryItem, { merge: true });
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

    const prevArch = readLocalPublicArchived();
    let nextLatest = prevArch.latestArchived;
    let nextOpen = prevArch.activeOpenHistory;
    if (effectiveHistoryItem) {
      const nextHistList = readLocalHistory().map(h =>
        h.id === historyId ? effectiveHistoryItem : h
      );
      if (nextHistList.length > 0) {
        saveLocalHistory(nextHistList);
        memSet(MEM_ORDER_HISTORY_KEY, nextHistList, CACHE_TTL.ORDER_HISTORY_MS);
      }
      if (nextLatest?.id === historyId) nextLatest = effectiveHistoryItem;
      if (nextOpen?.id === historyId) nextOpen = effectiveHistoryItem;
      await mirrorPublicArchivedToFirestoreIfAdmin(nextLatest, nextOpen);
    }

    saveLocalPublicArchived({
      latestArchived: nextLatest,
      activeOpenHistory: nextOpen,
      archivedRequests: effectiveList,
      ...(prevArch.archivedShortageNotes ? { archivedShortageNotes: prevArch.archivedShortageNotes } : {})
    });
    notifyOrderControlBroadcast({
      latestArchived: nextLatest,
      activeOpenHistory: nextOpen,
      archivedRequests: effectiveList
    });

    return {
      data: effectiveHistoryItem || effectiveData,
      ...(effectiveHistoryItem ? { historyItem: effectiveHistoryItem } : {}),
      requests: effectiveList,
      resolvedCount: resolvedCount || targets.length
    };
  }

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
    ...(serverHistoryItem ? { historyItem: serverHistoryItem } : {}),
    requests: effectiveList,
    resolvedCount: resolvedCount || targets.length
  };
}

export async function saveOrderShortageNote(payload: {
  dateKey: string;
  historyId?: string;
  pedido: number;
  cliente: string;
  note: string;
}): Promise<{ shortageNote: OrderShortageNote; shortageNotes: OrderShortageNote[] }> {
  const todayKey = payload.dateKey || getSaoPauloDateKey();
  const historyId = payload.historyId ? String(payload.historyId).trim() : '';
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
        ...(historyId ? { historyId } : {}),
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
    ...(historyId ? { historyId } : {}),
    pedido,
    cliente: cleanCliente,
    note: cleanNote,
    createdAt: nowIso,
    updatedAt: nowIso
  };

  if (historyId) {
    const prevArch = readLocalPublicArchived();
    const baseList = prevArch.archivedShortageNotes || [];
    const nextList = serverList
      ? serverList
      : sanitizeOrderShortageNotesList(
          [
            ...baseList.filter(
              n => !(n.id === noteId && (n.historyId || historyId) === historyId)
            ),
            effectiveNote
          ],
          todayKey
        );
    if (serverNote || fsSynced) {
      saveLocalPublicArchived({ ...prevArch, archivedShortageNotes: nextList });
      notifyOrderControlBroadcast({ archivedShortageNotes: nextList });
    }
    return { shortageNote: effectiveNote, shortageNotes: nextList };
  }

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
  historyId?: string;
  pedido: number;
}): Promise<{ shortageNotes: OrderShortageNote[] }> {
  const token = await getIdTokenOrNull();
  if (!token) {
    throw new Error('Sessão administrativa necessária para remover observações.');
  }

  const todayKey = payload.dateKey || getSaoPauloDateKey();
  const historyId = payload.historyId ? String(payload.historyId).trim() : '';
  const pedido = Number(payload.pedido);
  if (!Number.isInteger(pedido) || pedido < 1 || pedido > 60) {
    throw new Error('Número do pedido inválido.');
  }

  let serverList: OrderShortageNote[] | null = null;
  try {
    const queryStr = historyId ? `?historyId=${encodeURIComponent(historyId)}` : '';
    const res = await tryProxyFetch(`/api/order-control/shortage-note/${pedido}${queryStr}`, {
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

  if (historyId) {
    const prevArch = readLocalPublicArchived();
    const baseList = prevArch.archivedShortageNotes || [];
    const nextList =
      serverList ??
      baseList.filter(n => !(n.id === noteId && (!n.historyId || n.historyId === historyId)));
    saveLocalPublicArchived({ ...prevArch, archivedShortageNotes: nextList });
    notifyOrderControlBroadcast({ archivedShortageNotes: nextList });
    return { shortageNotes: nextList };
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
    separatorEntries?: Record<string, string>;
    separatorDepartures?: Record<string, string>;
    blockedSeparators?: string[];
    requests?: OrderSeparatorRequest[];
    shortageNotes?: OrderShortageNote[];
    latestArchived?: DailyOrderHistoryRecord | null;
    activeOpenHistory?: DailyOrderHistoryRecord | null;
    archivedRequests?: OrderSeparatorRequest[];
    archivedShortageNotes?: OrderShortageNote[];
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
      ...(raw.updatedBy ? { updatedBy: String(raw.updatedBy) } : {}),
      ...(raw.status === 'aberto' || raw.status === 'concluido' ? { status: raw.status } : {})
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
        const nextEntries =
          evt.data.separatorEntries && typeof evt.data.separatorEntries === 'object'
            ? sanitizeSeparatorDepartures(evt.data.separatorEntries)
            : undefined;
        const nextDeps =
          evt.data.separatorDepartures && typeof evt.data.separatorDepartures === 'object'
            ? sanitizeSeparatorDepartures(evt.data.separatorDepartures)
            : undefined;
        const nextBlocked = Array.isArray(evt.data.blockedSeparators)
          ? sanitizeBlockedSeparatorsList(evt.data.blockedSeparators)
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
        const hasArchivedField =
          'latestArchived' in evt.data ||
          'activeOpenHistory' in evt.data ||
          Array.isArray(evt.data.archivedRequests) ||
          Array.isArray(evt.data.archivedShortageNotes);
        const nextLatestArchived =
          'latestArchived' in evt.data ? normalizeHistoryRecord(evt.data.latestArchived) : undefined;
        const nextActiveOpen =
          'activeOpenHistory' in evt.data ? normalizeHistoryRecord(evt.data.activeOpenHistory) : undefined;
        const exposed = nextActiveOpen ?? nextLatestArchived ?? undefined;
        const nextArchivedReqs = Array.isArray(evt.data.archivedRequests)
          ? sanitizeOrderRequestsList(
              evt.data.archivedRequests,
              exposed?.dateKey || evt.data.archivedRequests[0]?.dateKey || getSaoPauloDateKey()
            )
          : undefined;
        const nextArchivedNotes = Array.isArray(evt.data.archivedShortageNotes)
          ? sanitizeOrderShortageNotesList(
              evt.data.archivedShortageNotes,
              exposed?.dateKey || evt.data.archivedShortageNotes[0]?.dateKey || getSaoPauloDateKey()
            )
          : undefined;
        if (nextData) {
          saveLocalCurrent(nextData);
          writeMemCurrentPreservingMeta({
            data: nextData,
            rolledOverFrom: evt.data.rolledOverFrom || null,
            ...(nextSeps ? { separators: nextSeps } : {}),
            ...(nextEntries ? { separatorEntries: nextEntries } : {}),
            ...(nextDeps ? { separatorDepartures: nextDeps } : {}),
            ...(nextBlocked ? { blockedSeparators: nextBlocked } : {}),
            ...(nextReqs ? { requests: nextReqs } : {}),
            ...(nextNotes ? { shortageNotes: nextNotes } : {}),
            ...(nextLatestArchived !== undefined ? { latestArchived: nextLatestArchived } : {}),
            ...(nextActiveOpen !== undefined ? { activeOpenHistory: nextActiveOpen } : {}),
            ...(nextArchivedReqs ? { archivedRequests: nextArchivedReqs } : {}),
            ...(nextArchivedNotes ? { archivedShortageNotes: nextArchivedNotes } : {})
          });
        }
        if (nextSeps) {
          saveLocalSeparators(nextSeps);
          memSet(MEM_ORDER_SEPARATORS_KEY, nextSeps, CACHE_TTL.ORDER_SEPARATORS_MS);
        }
        if (nextEntries) {
          saveLocalEntries(nextEntries);
          memSet(MEM_ORDER_ENTRIES_KEY, nextEntries, CACHE_TTL.ORDER_SEPARATORS_MS);
        }
        if (nextDeps) {
          saveLocalDepartures(nextDeps);
          memSet(MEM_ORDER_DEPARTURES_KEY, nextDeps, CACHE_TTL.ORDER_SEPARATORS_MS);
        }
        if (nextBlocked) {
          saveLocalBlocked(nextBlocked);
          memSet(MEM_ORDER_BLOCKED_KEY, nextBlocked, CACHE_TTL.ORDER_SEPARATORS_MS);
        }
        if (nextReqs) {
          saveLocalRequests(nextReqs, nextData?.dateKey || getSaoPauloDateKey());
          memSet(MEM_ORDER_REQUESTS_KEY, nextReqs, CACHE_TTL.ORDER_CONTROL_MS);
        }
        if (nextNotes) {
          saveLocalShortageNotes(nextNotes, nextData?.dateKey || getSaoPauloDateKey());
          memSet(MEM_ORDER_SHORTAGE_NOTES_KEY, nextNotes, CACHE_TTL.ORDER_CONTROL_MS);
        }
        if (hasArchivedField) {
          const prevArch = readLocalPublicArchived();
          saveLocalPublicArchived({
            latestArchived:
              nextLatestArchived !== undefined ? nextLatestArchived : prevArch.latestArchived,
            activeOpenHistory:
              nextActiveOpen !== undefined ? nextActiveOpen : prevArch.activeOpenHistory,
            ...(nextArchivedReqs ? { archivedRequests: nextArchivedReqs } : {}),
            ...(nextArchivedNotes ? { archivedShortageNotes: nextArchivedNotes } : {})
          });
        }
        if (nextData || nextSeps || nextEntries || nextDeps || nextBlocked || nextReqs || nextNotes || hasArchivedField) {
          options.onUpdate({
            data: nextData,
            separators: nextSeps,
            separatorEntries: nextEntries,
            separatorDepartures: nextDeps,
            blockedSeparators: nextBlocked,
            requests: nextReqs,
            shortageNotes: nextNotes,
            ...(nextLatestArchived !== undefined ? { latestArchived: nextLatestArchived } : {}),
            ...(nextActiveOpen !== undefined ? { activeOpenHistory: nextActiveOpen } : {}),
            ...(nextArchivedReqs ? { archivedRequests: nextArchivedReqs } : {}),
            ...(nextArchivedNotes ? { archivedShortageNotes: nextArchivedNotes } : {}),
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
          const nextEntries =
            parsed?.separatorEntries && typeof parsed.separatorEntries === 'object'
              ? sanitizeSeparatorDepartures(parsed.separatorEntries)
              : undefined;
          const nextDeps =
            parsed?.separatorDepartures && typeof parsed.separatorDepartures === 'object'
              ? sanitizeSeparatorDepartures(parsed.separatorDepartures)
              : undefined;
          const nextBlocked = Array.isArray(parsed?.blockedSeparators)
            ? sanitizeBlockedSeparatorsList(parsed.blockedSeparators)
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
          const nextLatestArchived =
            'latestArchived' in (parsed || {})
              ? normalizeHistoryRecord(parsed.latestArchived)
              : undefined;
          const nextActiveOpen =
            'activeOpenHistory' in (parsed || {})
              ? normalizeHistoryRecord(parsed.activeOpenHistory)
              : undefined;
          const exposed = nextActiveOpen ?? nextLatestArchived ?? null;
          const nextArchivedReqs = Array.isArray(parsed?.archivedRequests)
            ? sanitizeOrderRequestsList(
                parsed.archivedRequests,
                exposed?.dateKey || parsed.archivedRequests[0]?.dateKey || getSaoPauloDateKey()
              )
            : [];
          const nextArchivedNotes = Array.isArray(parsed?.archivedShortageNotes)
            ? sanitizeOrderShortageNotesList(
                parsed.archivedShortageNotes,
                exposed?.dateKey || parsed.archivedShortageNotes[0]?.dateKey || getSaoPauloDateKey()
              )
            : [];
          if (nextData) {
            saveLocalCurrent(nextData);
            memSet(
              MEM_ORDER_CURRENT_KEY,
              {
                data: nextData,
                rolledOverFrom: parsed?.rolledOverFrom || null,
                separators: nextSeps ?? memGet<string[]>(MEM_ORDER_SEPARATORS_KEY) ?? undefined,
                separatorEntries:
                  nextEntries ?? memGet<Record<string, string>>(MEM_ORDER_ENTRIES_KEY) ?? undefined,
                separatorDepartures:
                  nextDeps ?? memGet<Record<string, string>>(MEM_ORDER_DEPARTURES_KEY) ?? undefined,
                blockedSeparators:
                  nextBlocked ?? memGet<string[]>(MEM_ORDER_BLOCKED_KEY) ?? undefined,
                requests: nextReqs ?? memGet<OrderSeparatorRequest[]>(MEM_ORDER_REQUESTS_KEY) ?? undefined,
                shortageNotes:
                  nextNotes ?? memGet<OrderShortageNote[]>(MEM_ORDER_SHORTAGE_NOTES_KEY) ?? undefined,
                ...(nextLatestArchived !== undefined ? { latestArchived: nextLatestArchived } : {}),
                ...(nextActiveOpen !== undefined ? { activeOpenHistory: nextActiveOpen } : {}),
                archivedRequests: nextArchivedReqs,
                archivedShortageNotes: nextArchivedNotes
              },
              CACHE_TTL.ORDER_CONTROL_MS
            );
          }
          if (nextSeps) {
            saveLocalSeparators(nextSeps);
            memSet(MEM_ORDER_SEPARATORS_KEY, nextSeps, CACHE_TTL.ORDER_SEPARATORS_MS);
          }
          if (nextEntries) {
            saveLocalEntries(nextEntries);
            memSet(MEM_ORDER_ENTRIES_KEY, nextEntries, CACHE_TTL.ORDER_SEPARATORS_MS);
          }
          if (nextDeps) {
            saveLocalDepartures(nextDeps);
            memSet(MEM_ORDER_DEPARTURES_KEY, nextDeps, CACHE_TTL.ORDER_SEPARATORS_MS);
          }
          if (nextBlocked) {
            saveLocalBlocked(nextBlocked);
            memSet(MEM_ORDER_BLOCKED_KEY, nextBlocked, CACHE_TTL.ORDER_SEPARATORS_MS);
          }
          if (nextReqs) {
            saveLocalRequests(nextReqs, nextData?.dateKey || getSaoPauloDateKey());
            memSet(MEM_ORDER_REQUESTS_KEY, nextReqs, CACHE_TTL.ORDER_CONTROL_MS);
          }
          if (nextNotes) {
            saveLocalShortageNotes(nextNotes, nextData?.dateKey || getSaoPauloDateKey());
            memSet(MEM_ORDER_SHORTAGE_NOTES_KEY, nextNotes, CACHE_TTL.ORDER_CONTROL_MS);
          }
          if (nextLatestArchived !== undefined || nextActiveOpen !== undefined) {
            saveLocalPublicArchived({
              latestArchived: nextLatestArchived ?? null,
              activeOpenHistory: nextActiveOpen ?? null,
              archivedRequests: nextArchivedReqs,
              archivedShortageNotes: nextArchivedNotes
            });
          }
          if (
            nextData ||
            nextSeps ||
            nextEntries ||
            nextDeps ||
            nextBlocked ||
            nextReqs ||
            nextNotes ||
            nextLatestArchived !== undefined ||
            nextActiveOpen !== undefined
          ) {
            options.onUpdate({
              data: nextData,
              separators: nextSeps,
              separatorEntries: nextEntries,
              separatorDepartures: nextDeps,
              blockedSeparators: nextBlocked,
              requests: nextReqs,
              shortageNotes: nextNotes,
              ...(nextLatestArchived !== undefined ? { latestArchived: nextLatestArchived } : {}),
              ...(nextActiveOpen !== undefined ? { activeOpenHistory: nextActiveOpen } : {}),
              archivedRequests: nextArchivedReqs,
              archivedShortageNotes: nextArchivedNotes,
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
        const cachedIsPopulated = Boolean(cached?.data && hasDailyOrderContent(cached.data));
        const nextIsPopulated = hasDailyOrderContent(nextData);
        const allowOverwrite =
          !cached?.data?.updatedAt ||
          (nextIsPopulated && nextData.updatedAt >= cached.data.updatedAt) ||
          (!cachedIsPopulated && nextData.updatedAt >= cached.data.updatedAt) ||
          (cachedIsPopulated && !nextIsPopulated && nextData.updatedAt > cached.data.updatedAt);
        if (allowOverwrite) {
          saveLocalCurrent(nextData);
          writeMemCurrentPreservingMeta({
            data: nextData,
            rolledOverFrom: null
          });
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
        const raw = snap.data() as {
          names?: unknown;
          entryTimes?: unknown;
          departureTimes?: unknown;
          blockedNames?: unknown;
        };
        const nextSeps = Array.isArray(raw?.names)
          ? sanitizeSeparatorsList(raw.names)
          : undefined;
        if (nextSeps) {
          saveLocalSeparators(nextSeps);
          memSet(MEM_ORDER_SEPARATORS_KEY, nextSeps, CACHE_TTL.ORDER_SEPARATORS_MS);
        }
        const nextEntries =
          raw?.entryTimes && typeof raw.entryTimes === 'object'
            ? sanitizeSeparatorDepartures(raw.entryTimes)
            : undefined;
        if (nextEntries) {
          saveLocalEntries(nextEntries);
          memSet(MEM_ORDER_ENTRIES_KEY, nextEntries, CACHE_TTL.ORDER_SEPARATORS_MS);
        }
        const nextDeps =
          raw?.departureTimes && typeof raw.departureTimes === 'object'
            ? sanitizeSeparatorDepartures(raw.departureTimes)
            : undefined;
        if (nextDeps) {
          saveLocalDepartures(nextDeps);
          memSet(MEM_ORDER_DEPARTURES_KEY, nextDeps, CACHE_TTL.ORDER_SEPARATORS_MS);
        }
        const nextBlocked = Array.isArray(raw?.blockedNames)
          ? sanitizeBlockedSeparatorsList(raw.blockedNames)
          : undefined;
        if (nextBlocked) {
          saveLocalBlocked(nextBlocked);
          memSet(MEM_ORDER_BLOCKED_KEY, nextBlocked, CACHE_TTL.ORDER_SEPARATORS_MS);
        }
        if (nextSeps || nextEntries || nextDeps || nextBlocked) {
          options.onUpdate({
            separators: nextSeps,
            separatorEntries: nextEntries,
            separatorDepartures: nextDeps,
            blockedSeparators: nextBlocked,
            source: 'firestore'
          });
        }
      },
      () => {
        // Silent fallback
      }
    );
    cleanups.push(unsubSeps);
  } catch {
    // ignore listener setup failure
  }

  // Listen to exposed archived sheet (latestArchived / activeOpenHistory) for real-time open/completed transitions
  // and dynamically attach live Firestore listeners for that archived sheet's requests and shortage notes
  let activeArchSubKey = '';
  let unsubArchReqs: (() => void) | null = null;
  let unsubArchNotes: (() => void) | null = null;
  const stopArchivedItemListeners = () => {
    if (unsubArchReqs) {
      try {
        unsubArchReqs();
      } catch {
        // ignore cleanup error
      }
      unsubArchReqs = null;
    }
    if (unsubArchNotes) {
      try {
        unsubArchNotes();
      } catch {
        // ignore cleanup error
      }
      unsubArchNotes = null;
    }
  };
  cleanups.push(stopArchivedItemListeners);

  try {
    const unsubPubArch = onSnapshot(
      doc(db, CURRENT_DOC_COLLECTION, PUBLIC_ARCHIVED_DOC_ID),
      snap => {
        if (disposed || !snap.exists()) return;
        const raw = snap.data() as { latestArchived?: unknown; activeOpenHistory?: unknown };
        const nextLatest = normalizeHistoryRecord(raw?.latestArchived);
        const nextOpen = normalizeHistoryRecord(raw?.activeOpenHistory);
        const prevArch = readLocalPublicArchived();
        saveLocalPublicArchived({
          ...prevArch,
          latestArchived: nextLatest,
          activeOpenHistory: nextOpen
        });
        options.onUpdate({
          latestArchived: nextLatest,
          activeOpenHistory: nextOpen,
          source: 'firestore'
        });

        const exposed = nextOpen || nextLatest;
        const nextSubKey = exposed?.id && exposed?.dateKey ? `${exposed.id}:${exposed.dateKey}` : '';
        if (nextSubKey !== activeArchSubKey) {
          activeArchSubKey = nextSubKey;
          stopArchivedItemListeners();
          if (exposed?.id && exposed?.dateKey) {
            const archHistoryId = exposed.id;
            const archDateKey = exposed.dateKey;
            try {
              unsubArchReqs = onSnapshot(
                query(
                  collection(db, REQUESTS_COLLECTION),
                  where('dateKey', '==', archDateKey),
                  limit(60)
                ),
                reqSnap => {
                  if (disposed) return;
                  const nextArchReqs = sanitizeOrderRequestsList(
                    reqSnap.docs.map(d => ({ ...d.data(), id: d.id, historyId: archHistoryId })),
                    archDateKey
                  );
                  const latestPrev = readLocalPublicArchived();
                  saveLocalPublicArchived({ ...latestPrev, archivedRequests: nextArchReqs });
                  options.onUpdate({
                    archivedRequests: nextArchReqs,
                    source: 'firestore'
                  });
                },
                () => {
                  // Silent fallback
                }
              );
            } catch {
              // ignore listener setup failure
            }
            try {
              unsubArchNotes = onSnapshot(
                query(
                  collection(db, SHORTAGE_NOTES_COLLECTION),
                  where('dateKey', '==', archDateKey),
                  limit(60)
                ),
                noteSnap => {
                  if (disposed) return;
                  const nextArchNotes = sanitizeOrderShortageNotesList(
                    noteSnap.docs.map(d => ({ ...d.data(), id: d.id, historyId: archHistoryId })),
                    archDateKey
                  );
                  const latestPrev = readLocalPublicArchived();
                  saveLocalPublicArchived({ ...latestPrev, archivedShortageNotes: nextArchNotes });
                  options.onUpdate({
                    archivedShortageNotes: nextArchNotes,
                    source: 'firestore'
                  });
                },
                () => {
                  // Silent fallback
                }
              );
            } catch {
              // ignore listener setup failure
            }
          } else {
            const latestPrev = readLocalPublicArchived();
            saveLocalPublicArchived({
              ...latestPrev,
              archivedRequests: [],
              archivedShortageNotes: []
            });
            options.onUpdate({
              archivedRequests: [],
              archivedShortageNotes: [],
              source: 'firestore'
            });
          }
        }
      },
      () => {
        // Silent fallback
      }
    );
    cleanups.push(unsubPubArch);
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
