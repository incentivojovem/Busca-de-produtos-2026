import {
  collection,
  doc,
  getDocs,
  setDoc,
  deleteDoc,
  query,
  orderBy,
  limit
} from 'firebase/firestore';
import { db } from '../firebase';
import {
  DailyOrderRow,
  DataRow,
  DeliveryDeparturePoint,
  DeliveryRoute,
  DeliveryRouteStop,
  RouteCalculationResult
} from '../types';
import { tryProxyFetch } from './apiClient';
import { getClientCode, getName, valueByLabels } from './searchEngine';

const COLLECTION_NAME = 'deliveryRoutes';
const LOCAL_ROUTES_KEY = 'sf_delivery_routes_v1';
const LOCAL_ACTIVE_ROUTE_KEY = 'sf_active_delivery_route_id_v1';
const LOCAL_LAST_DEPARTURE_KEY = 'sf_last_departure_point_v1';
const LOCAL_GEO_CACHE_KEY = 'sf_route_geocode_cache_v2';

export interface GeocodeResponse {
  found: boolean;
  lat?: number;
  lng?: number;
  resolvedAddress?: string;
  source?: string;
  cep?: string;
  address?: string;
  bairro?: string;
  cidade?: string;
  uf?: string;
  error?: string;
}

export function formatCep(raw: string): string {
  const digits = String(raw || '').replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 5) return digits;
  return `${digits.slice(0, 5)}-${digits.slice(5)}`;
}

export function formatDistanceKm(meters?: number | null): string {
  if (!meters || !Number.isFinite(meters) || meters <= 0) return '0,0 km';
  return `${(meters / 1000).toFixed(1).replace('.', ',')} km`;
}

export function formatDurationPt(seconds?: number | null): string {
  if (!seconds || !Number.isFinite(seconds) || seconds <= 0) return '0 min';
  const totalMin = Math.max(1, Math.round(seconds / 60));
  if (totalMin < 60) return `${totalMin} min`;
  const h = Math.floor(totalMin / 60);
  const m = totalMin % 60;
  return m > 0 ? `${h}h ${m}min` : `${h}h`;
}

export function buildTodayDateKey(): string {
  const now = new Date();
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, '0');
  const d = String(now.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

export function readLastDeparturePoint(): DeliveryDeparturePoint {
  try {
    const raw = localStorage.getItem(LOCAL_LAST_DEPARTURE_KEY);
    if (raw) {
      const parsed = JSON.parse(raw) as Partial<DeliveryDeparturePoint>;
      return {
        label: String(parsed.label || 'Depósito / Distribuidora').slice(0, 120),
        address: String(parsed.address || '').slice(0, 240),
        cep: formatCep(String(parsed.cep || '')),
        lat: typeof parsed.lat === 'number' && Number.isFinite(parsed.lat) ? parsed.lat : null,
        lng: typeof parsed.lng === 'number' && Number.isFinite(parsed.lng) ? parsed.lng : null,
        resolvedAddress: parsed.resolvedAddress ? String(parsed.resolvedAddress) : ''
      };
    }
  } catch {
    // ignore storage read error
  }
  return {
    label: 'Depósito / Distribuidora',
    address: '',
    cep: '',
    lat: null,
    lng: null,
    resolvedAddress: ''
  };
}

export function saveLastDeparturePoint(dep: DeliveryDeparturePoint): void {
  try {
    const cleaned: DeliveryDeparturePoint = {
      label: String(dep.label || 'Depósito / Distribuidora').trim().slice(0, 120),
      address: String(dep.address || '').trim().slice(0, 240),
      cep: formatCep(dep.cep || ''),
      lat: typeof dep.lat === 'number' && Number.isFinite(dep.lat) ? dep.lat : null,
      lng: typeof dep.lng === 'number' && Number.isFinite(dep.lng) ? dep.lng : null,
      resolvedAddress: dep.resolvedAddress ? String(dep.resolvedAddress).slice(0, 260) : ''
    };
    localStorage.setItem(LOCAL_LAST_DEPARTURE_KEY, JSON.stringify(cleaned));
  } catch {
    // ignore storage write error
  }
}

export function readActiveRouteId(): string | null {
  try {
    return localStorage.getItem(LOCAL_ACTIVE_ROUTE_KEY) || null;
  } catch {
    return null;
  }
}

export function saveActiveRouteId(id: string | null): void {
  try {
    if (id) localStorage.setItem(LOCAL_ACTIVE_ROUTE_KEY, id);
    else localStorage.removeItem(LOCAL_ACTIVE_ROUTE_KEY);
  } catch {
    // ignore
  }
}

function readLocalRoutes(): DeliveryRoute[] {
  try {
    const raw = localStorage.getItem(LOCAL_ROUTES_KEY);
    if (!raw) return [];
    const parsed = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

function saveLocalRoutes(routes: DeliveryRoute[]): void {
  try {
    localStorage.setItem(LOCAL_ROUTES_KEY, JSON.stringify(routes.slice(0, 60)));
  } catch {
    // ignore
  }
}

export function buildStopFromClientRecord(record: DataRow, clientHeaders: string[] = []): DeliveryRouteStop {
  const code = getClientCode(record, clientHeaders);
  const name = getName({ category: 'clientes', record }, [], clientHeaders);
  const fantasia = valueByLabels(record, ['Nome Fantasia', 'NOME FANTASIA', 'Fantasia', 'FANTASIA']);
  const cnpj = valueByLabels(record, ['CNPJ', 'CPF/CNPJ', 'CPF', 'DOCUMENTO']);
  const phone = valueByLabels(record, ['Telefone', 'TELEFONE', 'Fone', 'FONE', 'Celular', 'CELULAR', 'WhatsApp']);
  const address = valueByLabels(record, ['Endereço', 'ENDEREÇO', 'ENDERECO', 'Logradouro', 'LOGRADOURO', 'Rua', 'RUA', 'Avenida', 'AVENIDA']);
  const cep = formatCep(valueByLabels(record, ['CEP', 'Cep', 'cep', 'C.E.P.', 'Código Postal', 'CODIGO POSTAL']));
  const bairro = valueByLabels(record, ['Bairro', 'BAIRRO', 'Bairro/Distrito', 'BAIRRO/DISTRITO', 'Distrito', 'DISTRITO']);
  const cidade = valueByLabels(record, ['Cidade', 'CIDADE', 'Município', 'MUNICIPIO', 'MUNICÍPIO']);
  const uf = valueByLabels(record, ['UF', 'Estado', 'ESTADO']).toUpperCase();

  return {
    id: `stop_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    clientDocId: record._docId || '',
    code: String(code || '').trim(),
    name: String(name || 'Cliente').trim(),
    fantasia: String(fantasia || '').trim(),
    cnpj: String(cnpj || '').trim(),
    phone: String(phone || '').trim(),
    address: String(address || '').trim(),
    cep,
    bairro: String(bairro || '').trim(),
    cidade: String(cidade || '').trim(),
    uf: String(uf || '').trim(),
    obs: '',
    priority: 'normal',
    scheduledTime: '',
    lat: null,
    lng: null,
    geocodeStatus: 'idle'
  };
}

function normalizeHistoryLookupText(raw: string): string {
  return String(raw || '')
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, ' ')
    .trim();
}

function normalizeClientCodeKey(raw: string): string {
  const cleaned = String(raw || '')
    .toUpperCase()
    .replace(/\s+/g, '')
    .trim();
  if (!cleaned) return '';
  if (/^\d+$/.test(cleaned)) {
    return cleaned.replace(/^0+/, '') || '0';
  }
  return cleaned;
}

function splitOrderClientText(raw: string): { code: string; name: string; hasCode: boolean } {
  const value = String(raw ?? '').trim();
  const match = value.match(/^([A-Za-z0-9./]+)\s*[-–—]\s*(.+)$/);
  if (match) {
    return {
      code: match[1].trim(),
      name: match[2].trim(),
      hasCode: true
    };
  }
  return {
    code: '',
    name: value,
    hasCode: false
  };
}

export interface HistoryStopsBuildResult {
  stops: DeliveryRouteStop[];
  matchedCount: number;
  unmatchedCount: number;
  unmatchedStopIds: string[];
  mergedDuplicatesCount: number;
  totalOrdersCount: number;
}

export function buildStopsFromOrderHistory(
  rows: DailyOrderRow[],
  clients: DataRow[],
  clientHeaders: string[] = []
): HistoryStopsBuildResult {
  const byCode = new Map<string, DataRow>();
  const byName = new Map<string, DataRow[]>();
  const byCodeAndName = new Map<string, DataRow>();

  for (const record of clients) {
    const code = String(getClientCode(record, clientHeaders) || '').trim();
    const codeKey = normalizeClientCodeKey(code);
    if (codeKey && !byCode.has(codeKey)) {
      byCode.set(codeKey, record);
    }

    const name = String(getName({ category: 'clientes', record }, [], clientHeaders) || '').trim();
    const fantasia = String(
      valueByLabels(record, ['Nome Fantasia', 'NOME FANTASIA', 'Fantasia', 'FANTASIA']) || ''
    ).trim();

    const nameNorm = normalizeHistoryLookupText(name);
    if (nameNorm) {
      const list = byName.get(nameNorm) || [];
      list.push(record);
      byName.set(nameNorm, list);
      if (codeKey) byCodeAndName.set(`${codeKey}|${nameNorm}`, record);
    }

    const fantasiaNorm = normalizeHistoryLookupText(fantasia);
    if (fantasiaNorm && fantasiaNorm !== nameNorm) {
      const list = byName.get(fantasiaNorm) || [];
      list.push(record);
      byName.set(fantasiaNorm, list);
      if (codeKey) byCodeAndName.set(`${codeKey}|${fantasiaNorm}`, record);
    }
  }

  const stops: DeliveryRouteStop[] = [];
  const dedupeIndex = new Map<string, { stopIndex: number; pedidos: number[]; extraObs: string[] }>();
  const unmatchedStopIds: string[] = [];
  let matchedCount = 0;
  let unmatchedCount = 0;
  let mergedDuplicatesCount = 0;
  let totalOrdersCount = 0;

  for (const row of rows) {
    const rawCliente = String(row.cliente || '').trim();
    if (!rawCliente) continue;
    totalOrdersCount += 1;

    const { code, name } = splitOrderClientText(rawCliente);
    const codeKey = normalizeClientCodeKey(code);
    const nameNorm = normalizeHistoryLookupText(name);
    const fullNorm = normalizeHistoryLookupText(rawCliente);

    let matchedRecord: DataRow | undefined;
    if (codeKey && nameNorm && byCodeAndName.has(`${codeKey}|${nameNorm}`)) {
      matchedRecord = byCodeAndName.get(`${codeKey}|${nameNorm}`);
    } else if (codeKey && byCode.has(codeKey)) {
      matchedRecord = byCode.get(codeKey);
    } else if (nameNorm && (byName.get(nameNorm)?.length || 0) === 1) {
      matchedRecord = byName.get(nameNorm)![0];
    } else if (fullNorm && (byName.get(fullNorm)?.length || 0) === 1) {
      matchedRecord = byName.get(fullNorm)![0];
    }

    const rowObsClean = String(row.obs || '').trim();
    const dedupeKey = matchedRecord
      ? matchedRecord._docId
        ? `doc:${matchedRecord._docId}`
        : `code:${normalizeClientCodeKey(getClientCode(matchedRecord, clientHeaders))}|${normalizeHistoryLookupText(
            getName({ category: 'clientes', record: matchedRecord }, [], clientHeaders)
          )}`
      : `raw:${codeKey || ''}|${nameNorm || fullNorm}`;

    const existing = dedupeIndex.get(dedupeKey);
    if (existing) {
      mergedDuplicatesCount += 1;
      if (!existing.pedidos.includes(row.pedido)) {
        existing.pedidos.push(row.pedido);
      }
      if (rowObsClean && !existing.extraObs.includes(rowObsClean)) {
        existing.extraObs.push(rowObsClean);
      }
      const existingStop = stops[existing.stopIndex];
      if (row.prioridade) {
        existingStop.priority = 'alta';
      }
      const pedLabel =
        existing.pedidos.length > 1
          ? `Pedidos Nº ${existing.pedidos.join(', ')}`
          : `Pedido Nº ${existing.pedidos[0]}`;
      existingStop.obs = [pedLabel, ...existing.extraObs].join(' · ').slice(0, 300);
      continue;
    }

    let stop: DeliveryRouteStop;
    if (matchedRecord) {
      stop = buildStopFromClientRecord(matchedRecord, clientHeaders);
      matchedCount += 1;
    } else {
      stop = {
        id: `stop_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
        clientDocId: '',
        code: code || '',
        name: name || rawCliente,
        fantasia: '',
        cnpj: '',
        phone: '',
        address: '',
        cep: '',
        bairro: '',
        cidade: '',
        uf: '',
        obs: '',
        priority: 'normal',
        scheduledTime: '',
        lat: null,
        lng: null,
        geocodeStatus: 'idle'
      };
      unmatchedCount += 1;
      unmatchedStopIds.push(stop.id);
    }

    if (row.prioridade) {
      stop.priority = 'alta';
    }
    const extraObs = rowObsClean ? [rowObsClean] : [];
    stop.obs = [`Pedido Nº ${row.pedido}`, ...extraObs].join(' · ').slice(0, 300);

    dedupeIndex.set(dedupeKey, {
      stopIndex: stops.length,
      pedidos: [row.pedido],
      extraObs
    });
    stops.push(stop);
  }

  return {
    stops,
    matchedCount,
    unmatchedCount,
    unmatchedStopIds,
    mergedDuplicatesCount,
    totalOrdersCount
  };
}

export function createNewRouteObject(
  name: string,
  userEmail: string,
  departure?: DeliveryDeparturePoint,
  options?: {
    dateKey?: string;
    stops?: DeliveryRouteStop[];
    notes?: string;
  }
): DeliveryRoute {
  const nowIso = new Date().toISOString();
  const baseDeparture = departure || readLastDeparturePoint();
  return {
    id: `rota_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: String(name || `Rota ${new Date().toLocaleDateString('pt-BR')}`).trim().slice(0, 140),
    dateKey: String(options?.dateKey || buildTodayDateKey()).slice(0, 20),
    driverName: '',
    vehiclePlate: '',
    vehicleHelper: '',
    notes: String(options?.notes || '').slice(0, 1000),
    departure: {
      label: baseDeparture.label || 'Depósito / Distribuidora',
      address: baseDeparture.address || '',
      cep: formatCep(baseDeparture.cep || ''),
      lat: baseDeparture.lat ?? null,
      lng: baseDeparture.lng ?? null,
      resolvedAddress: baseDeparture.resolvedAddress || ''
    },
    stops: Array.isArray(options?.stops) ? options!.stops : [],
    totalDistanceMeters: null,
    totalDurationSeconds: null,
    createdAt: nowIso,
    createdBy: userEmail || 'admin',
    updatedAt: nowIso,
    updatedBy: userEmail || 'admin'
  };
}

function sanitizeRouteForSave(route: DeliveryRoute, updatedBy: string): DeliveryRoute {
  return {
    id: String(route.id),
    name: String(route.name || 'Rota de Entrega').trim().slice(0, 140) || 'Rota de Entrega',
    dateKey: String(route.dateKey || buildTodayDateKey()).slice(0, 20),
    driverName: String(route.driverName || '').slice(0, 120),
    vehiclePlate: String(route.vehiclePlate || '').toUpperCase().slice(0, 20),
    vehicleHelper: String(route.vehicleHelper || '').slice(0, 120),
    notes: String(route.notes || '').slice(0, 1000),
    departure: {
      label: String(route.departure?.label || 'Depósito / Distribuidora').slice(0, 120),
      address: String(route.departure?.address || '').slice(0, 240),
      cep: formatCep(route.departure?.cep || ''),
      lat: typeof route.departure?.lat === 'number' && Number.isFinite(route.departure.lat) ? route.departure.lat : null,
      lng: typeof route.departure?.lng === 'number' && Number.isFinite(route.departure.lng) ? route.departure.lng : null,
      resolvedAddress: String(route.departure?.resolvedAddress || '').slice(0, 260)
    },
    stops: (Array.isArray(route.stops) ? route.stops : []).slice(0, 80).map(s => ({
      id: String(s.id || `stop_${Math.random().toString(36).slice(2, 8)}`),
      clientDocId: String(s.clientDocId || '').slice(0, 180),
      code: String(s.code || '').slice(0, 40),
      name: String(s.name || 'Cliente').slice(0, 180),
      fantasia: String(s.fantasia || '').slice(0, 160),
      cnpj: String(s.cnpj || '').slice(0, 32),
      phone: String(s.phone || '').slice(0, 40),
      address: String(s.address || '').slice(0, 240),
      cep: formatCep(s.cep || ''),
      bairro: String(s.bairro || '').slice(0, 120),
      cidade: String(s.cidade || '').slice(0, 120),
      uf: String(s.uf || '').slice(0, 4).toUpperCase(),
      obs: String(s.obs || '').slice(0, 300),
      priority: s.priority === 'alta' || s.priority === 'baixa' ? s.priority : 'normal',
      scheduledTime: /^\d{2}:\d{2}$/.test(String(s.scheduledTime || '').trim())
        ? String(s.scheduledTime).trim()
        : '',
      lat: typeof s.lat === 'number' && Number.isFinite(s.lat) ? s.lat : null,
      lng: typeof s.lng === 'number' && Number.isFinite(s.lng) ? s.lng : null,
      geocodeStatus:
        typeof s.lat === 'number' &&
        Number.isFinite(s.lat) &&
        typeof s.lng === 'number' &&
        Number.isFinite(s.lng)
          ? 'found'
          : s.geocodeStatus || 'idle',
      geocodeSource: String(s.geocodeSource || '').slice(0, 60),
      resolvedAddress: String(s.resolvedAddress || '').slice(0, 260)
    })),
    totalDistanceMeters:
      typeof route.totalDistanceMeters === 'number' && Number.isFinite(route.totalDistanceMeters)
        ? Math.round(route.totalDistanceMeters)
        : null,
    totalDurationSeconds:
      typeof route.totalDurationSeconds === 'number' && Number.isFinite(route.totalDurationSeconds)
        ? Math.round(route.totalDurationSeconds)
        : null,
    createdAt: route.createdAt || new Date().toISOString(),
    createdBy: String(route.createdBy || updatedBy || 'admin').slice(0, 160),
    updatedAt: new Date().toISOString(),
    updatedBy: String(updatedBy || 'usuario').slice(0, 160)
  };
}

export async function fetchDeliveryRoutes(): Promise<DeliveryRoute[]> {
  try {
    const q = query(collection(db, COLLECTION_NAME), orderBy('updatedAt', 'desc'), limit(40));
    const snap = await getDocs(q);
    const remote = snap.docs.map(d => {
      const data = d.data() as Partial<DeliveryRoute>;
      return {
        ...(data as DeliveryRoute),
        id: d.id,
        stops: Array.isArray(data.stops) ? data.stops : [],
        departure: data.departure || readLastDeparturePoint()
      };
    });
    saveLocalRoutes(remote);
    return remote;
  } catch (err) {
    console.warn('Firestore deliveryRoutes read fallback to localStorage:', err);
    return readLocalRoutes();
  }
}

export async function saveDeliveryRoute(
  route: DeliveryRoute,
  updatedBy: string
): Promise<{ route: DeliveryRoute; syncedRemote: boolean; error?: string }> {
  const cleaned = sanitizeRouteForSave(route, updatedBy);
  const currentLocal = readLocalRoutes();
  const nextLocal = [cleaned, ...currentLocal.filter(r => r.id !== cleaned.id)].sort((a, b) =>
    String(b.updatedAt).localeCompare(String(a.updatedAt))
  );
  saveLocalRoutes(nextLocal);

  if (cleaned.departure.address || cleaned.departure.cep) {
    saveLastDeparturePoint(cleaned.departure);
  }

  try {
    await setDoc(doc(db, COLLECTION_NAME, cleaned.id), cleaned, { merge: false });
    return { route: cleaned, syncedRemote: true };
  } catch (err: any) {
    console.warn('Firestore deliveryRoutes write warning (saved locally):', err);
    return {
      route: cleaned,
      syncedRemote: false,
      error: err?.code === 'permission-denied' ? 'Sem permissão no Firestore (verifique as regras de segurança).' : undefined
    };
  }
}

export async function deleteDeliveryRoute(
  routeId: string
): Promise<{ deletedRemote: boolean; error?: string }> {
  const nextLocal = readLocalRoutes().filter(r => r.id !== routeId);
  saveLocalRoutes(nextLocal);
  if (readActiveRouteId() === routeId) {
    saveActiveRouteId(nextLocal[0]?.id || null);
  }
  try {
    await deleteDoc(doc(db, COLLECTION_NAME, routeId));
    return { deletedRemote: true };
  } catch (err: any) {
    console.warn('Firestore deliveryRoutes delete warning:', err);
    return {
      deletedRemote: false,
      error: err?.code === 'permission-denied' ? 'Sem permissão para excluir no Firestore.' : undefined
    };
  }
}

function readLocalGeoCache(): Record<string, GeocodeResponse & { ts: number }> {
  try {
    const raw = localStorage.getItem(LOCAL_GEO_CACHE_KEY);
    return raw ? JSON.parse(raw) : {};
  } catch {
    return {};
  }
}

function writeLocalGeoCache(key: string, val: GeocodeResponse): void {
  try {
    const cache = readLocalGeoCache();
    cache[key] = { ...val, ts: Date.now() };
    const entries = Object.entries(cache).sort((a, b) => (b[1].ts || 0) - (a[1].ts || 0)).slice(0, 300);
    localStorage.setItem(LOCAL_GEO_CACHE_KEY, JSON.stringify(Object.fromEntries(entries)));
  } catch {
    // ignore
  }
}

function normGeoText(v: unknown): string {
  return String(v ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isSpecialRangeCep(cepDigits: string): boolean {
  if (cepDigits.length !== 8) return false;
  const suffix = Number.parseInt(cepDigits.slice(5), 10);
  return suffix >= 900 || suffix === 0;
}

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (deg: number) => (deg * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function scoreClientNominatimCandidate(
  cand: { lat: number; lng: number; displayName: string; address: Record<string, any> },
  target: { cep: string; endereco: string; bairro: string; cidade: string; uf: string }
): number {
  const addr = cand.address || {};
  const disp = normGeoText(cand.displayName);
  const candCity = normGeoText(addr.city || addr.town || addr.village || addr.municipality || '');
  const candStateCode = normGeoText(
    addr['ISO3166-2-lvl4'] ? String(addr['ISO3166-2-lvl4']).replace(/^br-/i, '') : ''
  );
  const candSuburb = normGeoText(
    addr.suburb || addr.neighbourhood || addr.quarter || addr.city_district || addr.district || ''
  );
  const candRoad = normGeoText(addr.road || addr.pedestrian || '');
  const candPostcode = String(addr.postcode || '').replace(/\D/g, '');

  const tCity = normGeoText(target.cidade);
  const tBairro = normGeoText(target.bairro);
  const tUf = normGeoText(target.uf);
  const tRoad = normGeoText(
    target.endereco
      .replace(/\b(?:KM|LOTE|LT|QD|QUADRA|SALA|SL|APT|APTO|LOJA|LJ|N|NO|NUM|NUMERO)\b.*$/i, '')
      .replace(/\d+/g, '')
  );

  let score = 0;
  if (tUf && candStateCode && candStateCode !== tUf) return -100;
  if (tUf && (candStateCode === tUf || disp.includes(tUf))) score += 10;

  if (tCity) {
    const cityMatches =
      (candCity && (candCity === tCity || candCity.includes(tCity) || tCity.includes(candCity))) ||
      disp.includes(tCity);
    if (!cityMatches) return -50;
    score += 45;
  }

  if (tBairro) {
    const bairroWords = tBairro.split(' ').filter(w => w.length >= 3);
    const exactBairro =
      (candSuburb && (candSuburb === tBairro || candSuburb.includes(tBairro) || tBairro.includes(candSuburb))) ||
      disp.includes(tBairro);
    if (exactBairro) score += 40;
    else if (bairroWords.length > 0 && bairroWords.every(w => candSuburb.includes(w) || disp.includes(w))) {
      score += 28;
    } else if (candSuburb) {
      score -= 22;
    }
  }

  if (tRoad && tRoad.length >= 4) {
    const roadWords = tRoad
      .split(' ')
      .filter(w => w.length >= 3 && !['rua', 'avenida', 'travessa', 'estrada', 'rodovia'].includes(w));
    if (candRoad && (candRoad.includes(tRoad) || tRoad.includes(candRoad))) score += 35;
    else if (roadWords.length > 0 && roadWords.every(w => candRoad.includes(w) || disp.includes(w))) {
      score += 24;
    }
  }

  if (target.cep.length === 8 && candPostcode.length === 8) {
    if (candPostcode === target.cep) score += 30;
    else if (candPostcode.slice(0, 5) === target.cep.slice(0, 5)) {
      score += isSpecialRangeCep(target.cep) ? 8 : 12;
    } else {
      score -= 10;
    }
  }

  return score;
}

async function geocodeLocationDirect(params: {
  cep: string;
  endereco: string;
  bairro: string;
  cidade: string;
  uf: string;
  q: string;
}): Promise<GeocodeResponse> {
  let cep = params.cep;
  let endereco = params.endereco;
  let bairro = params.bairro;
  let cidade = params.cidade;
  let uf = params.uf;
  const freeQuery = params.q;
  const specialCep = isSpecialRangeCep(cep);

  const agreesText = (a: string, b: string) => {
    const na = normGeoText(a);
    const nb = normGeoText(b);
    return !na || !nb || na === nb || na.includes(nb) || nb.includes(na);
  };

  let brasilApiLatLng: { lat: number; lng: number } | null = null;
  if (cep.length === 8) {
    try {
      const brRes = await fetch(`https://brasilapi.com.br/api/cep/v2/${cep}`);
      if (brRes.ok) {
        const d = await brRes.json();
        const cCity = String(d?.city || '').trim();
        const cBairro = String(d?.neighborhood || '').trim();
        const okCity = agreesText(cidade, cCity);
        const okBairro = agreesText(bairro, cBairro);
        if (!endereco && d?.street && okCity && okBairro) endereco = String(d.street).trim();
        if (!bairro && cBairro) bairro = cBairro;
        if (!cidade && cCity) cidade = cCity;
        if (!uf && d?.state) uf = String(d.state).trim().toUpperCase();
        const lat = Number(d?.location?.coordinates?.latitude);
        const lng = Number(d?.location?.coordinates?.longitude);
        if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0) && okCity && okBairro) {
          brasilApiLatLng = { lat, lng };
        }
      }
    } catch {
      // continue
    }
    if (!endereco || !bairro || !cidade) {
      try {
        const vcRes = await fetch(`https://viacep.com.br/ws/${cep}/json/`);
        if (vcRes.ok) {
          const d = await vcRes.json();
          if (d && !d.erro) {
            const vCity = String(d.localidade || '').trim();
            const vBairro = String(d.bairro || '').trim();
            if (!endereco && d.logradouro && agreesText(cidade, vCity) && agreesText(bairro, vBairro)) {
              endereco = String(d.logradouro).trim();
            }
            if (!bairro && vBairro) bairro = vBairro;
            if (!cidade && vCity) cidade = vCity;
            if (!uf && d.uf) uf = String(d.uf).trim().toUpperCase();
          }
        }
      } catch {
        // continue
      }
    }
  }

  const formattedCep = cep.length === 8 ? `${cep.slice(0, 5)}-${cep.slice(5)}` : '';
  const cleanEndereco = endereco.replace(/\b(?:KM|LOTE|LT|QD|QUADRA|SALA|SL|APT|APTO|LOJA|LJ)\b.*$/i, '').trim();
  const target = { cep, endereco, bairro, cidade, uf };

  if (brasilApiLatLng && !specialCep && !/\d/.test(endereco)) {
    return {
      found: true,
      lat: brasilApiLatLng.lat,
      lng: brasilApiLatLng.lng,
      resolvedAddress: [endereco, bairro, cidade, uf, formattedCep].filter(Boolean).join(', ') || `CEP ${formattedCep}`,
      source: 'brasilapi-cep-validado',
      cep: formattedCep,
      address: endereco,
      bairro,
      cidade,
      uf
    };
  }

  const attempts: Array<{ params: Record<string, string>; label: string; minScore: number }> = [];
  if (freeQuery) attempts.push({ params: { q: `${freeQuery}, Brasil` }, label: 'openstreetmap-busca', minScore: 0 });
  if (endereco && bairro && cidade) {
    attempts.push({
      params: { q: [cleanEndereco || endereco, bairro, cidade, uf, 'Brasil'].filter(Boolean).join(', ') },
      label: 'endereco-bairro-cidade',
      minScore: 60
    });
  }
  if (formattedCep && bairro && cidade) {
    attempts.push({
      params: { q: [formattedCep, bairro, cidade, uf, 'Brasil'].filter(Boolean).join(', ') },
      label: 'cep-bairro-cidade',
      minScore: 65
    });
  }
  if (bairro && cidade) {
    attempts.push({
      params: { q: [bairro, cidade, uf, 'Brasil'].filter(Boolean).join(', ') },
      label: specialCep ? 'cep-especial-bairro-cidade' : 'bairro-cidade',
      minScore: 50
    });
  }
  if (formattedCep && cidade && !specialCep) {
    attempts.push({
      params: { postalcode: formattedCep, city: cidade, ...(uf ? { state: uf } : {}) },
      label: 'cep-cidade',
      minScore: 45
    });
  }
  if (cidade) {
    attempts.push({
      params: { q: [cidade, uf, 'Brasil'].filter(Boolean).join(', ') },
      label: 'cidade',
      minScore: 25
    });
  }

  let best: { lat: number; lng: number; displayName: string; score: number; label: string } | null = null;
  for (const attempt of attempts.slice(0, 6)) {
    try {
      const qs = new URLSearchParams({
        format: 'jsonv2',
        addressdetails: '1',
        limit: '5',
        countrycodes: 'br',
        'accept-language': 'pt-BR',
        ...attempt.params
      });
      const r = await fetch(`https://nominatim.openstreetmap.org/search?${qs.toString()}`);
      if (!r.ok) continue;
      const list = await r.json();
      if (!Array.isArray(list)) continue;
      for (const item of list) {
        const lat = Number(item?.lat);
        const lng = Number(item?.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) continue;
        const cand = {
          lat,
          lng,
          displayName: String(item?.display_name || ''),
          address: item?.address && typeof item.address === 'object' ? item.address : {}
        };
        const score = scoreClientNominatimCandidate(cand, target);
        if (score >= attempt.minScore && (!best || score > best.score)) {
          best = { lat, lng, displayName: cand.displayName, score, label: attempt.label };
        }
      }
      if (best && best.score >= 90) break;
    } catch {
      // continue
    }
  }

  if (!best && brasilApiLatLng) {
    return {
      found: true,
      lat: brasilApiLatLng.lat,
      lng: brasilApiLatLng.lng,
      resolvedAddress: [endereco, bairro, cidade, uf, formattedCep].filter(Boolean).join(', ') || `CEP ${formattedCep}`,
      source: 'brasilapi-cep',
      cep: formattedCep,
      address: endereco,
      bairro,
      cidade,
      uf
    };
  }

  if (!best) {
    return {
      found: false,
      cep: formattedCep,
      address: endereco,
      bairro,
      cidade,
      uf,
      error: 'Localização não encontrada no mapa. Verifique CEP, bairro e cidade ou clique em "No mapa".'
    };
  }

  return {
    found: true,
    lat: best.lat,
    lng: best.lng,
    resolvedAddress: best.displayName,
    source: best.label,
    cep: formattedCep,
    address: endereco,
    bairro,
    cidade,
    uf
  };
}

function buildStraightFallbackClient(points: Array<{ lat: number; lng: number }>): RouteCalculationResult {
  let totalDist = 0;
  const legs: Array<{ distanceMeters: number; durationSeconds: number }> = [];
  for (let i = 0; i < points.length - 1; i++) {
    const d = haversineMeters(points[i].lat, points[i].lng, points[i + 1].lat, points[i + 1].lng);
    totalDist += d;
    legs.push({ distanceMeters: Math.round(d), durationSeconds: Math.round((d / 1000 / 35) * 3600) });
  }
  return {
    coordinates: points.map(p => [p.lat, p.lng] as [number, number]),
    distanceMeters: Math.round(totalDist),
    durationSeconds: Math.round((totalDist / 1000 / 35) * 3600),
    isFallback: true,
    legs
  };
}

function optimizeOrderNearestNeighbor(points: Array<{ lat: number; lng: number }>): number[] {
  const n = points.length;
  const visited = new Array<boolean>(n).fill(false);
  const order = [0];
  visited[0] = true;
  while (order.length < n) {
    const last = order[order.length - 1];
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 1; i < n; i++) {
      if (visited[i]) continue;
      const d = haversineMeters(points[last].lat, points[last].lng, points[i].lat, points[i].lng);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break;
    visited[bestIdx] = true;
    order.push(bestIdx);
  }
  // 2-opt refinement keeping origin fixed at index 0
  let improved = true;
  while (improved) {
    improved = false;
    for (let i = 1; i < order.length - 2; i++) {
      for (let j = i + 1; j < order.length - 1; j++) {
        const a = points[order[i - 1]];
        const b = points[order[i]];
        const c = points[order[j]];
        const d = points[order[j + 1]];
        const before = haversineMeters(a.lat, a.lng, b.lat, b.lng) + haversineMeters(c.lat, c.lng, d.lat, d.lng);
        const after = haversineMeters(a.lat, a.lng, c.lat, c.lng) + haversineMeters(b.lat, b.lng, d.lat, d.lng);
        if (after + 1 < before) {
          const reversed = order.slice(i, j + 1).reverse();
          order.splice(i, j - i + 1, ...reversed);
          improved = true;
        }
      }
    }
  }
  return order;
}

export async function geocodeLocation(params: {
  cep?: string;
  endereco?: string;
  bairro?: string;
  cidade?: string;
  uf?: string;
  cnpj?: string;
  q?: string;
}): Promise<GeocodeResponse> {
  const cleanCep = String(params.cep || '').replace(/\D/g, '').slice(0, 8);
  const key = [
    cleanCep,
    String(params.endereco || '').trim().toLowerCase(),
    String(params.bairro || '').trim().toLowerCase(),
    String(params.cidade || '').trim().toLowerCase(),
    String(params.uf || '').trim().toUpperCase(),
    String(params.cnpj || '').replace(/\D/g, ''),
    String(params.q || '').trim().toLowerCase()
  ].join('|');

  const cache = readLocalGeoCache();
  const cached = cache[key];
  if (cached && cached.found && Date.now() - cached.ts < 1000 * 60 * 60 * 24 * 7) {
    return cached;
  }

  try {
    const qs = new URLSearchParams();
    if (cleanCep) qs.set('cep', cleanCep);
    if (params.endereco) qs.set('endereco', params.endereco);
    if (params.bairro) qs.set('bairro', params.bairro);
    if (params.cidade) qs.set('cidade', params.cidade);
    if (params.uf) qs.set('uf', params.uf);
    if (params.cnpj) qs.set('cnpj', params.cnpj);
    if (params.q) qs.set('q', params.q);

    const res = await tryProxyFetch(`/api/routes/geocode?${qs.toString()}`);
    if (res?.ok) {
      const json = (await res.json()) as GeocodeResponse;
      if (json.found && typeof json.lat === 'number' && typeof json.lng === 'number') {
        writeLocalGeoCache(key, json);
      }
      return json;
    }

    // Direct CORS fallback for static hosts (e.g. GitHub Pages)
    const direct = await geocodeLocationDirect({
      cep: cleanCep,
      endereco: String(params.endereco || '').trim(),
      bairro: String(params.bairro || '').trim(),
      cidade: String(params.cidade || '').trim(),
      uf: String(params.uf || '').trim().toUpperCase(),
      q: String(params.q || '').trim()
    });
    if (direct.found && typeof direct.lat === 'number' && typeof direct.lng === 'number') {
      writeLocalGeoCache(key, direct);
    }
    return direct;
  } catch {
    return { found: false, error: 'Falha de conexão ao buscar coordenadas.' };
  }
}

export async function reverseGeocodeLocation(lat: number, lng: number): Promise<GeocodeResponse> {
  try {
    const qs = new URLSearchParams({ lat: String(lat), lng: String(lng) });
    const res = await tryProxyFetch(`/api/routes/reverse-geocode?${qs.toString()}`);
    if (res?.ok) {
      return (await res.json()) as GeocodeResponse;
    }

    // Direct Nominatim CORS fallback for static hosts (e.g. GitHub Pages)
    const directQs = new URLSearchParams({
      format: 'jsonv2',
      lat: String(lat),
      lon: String(lng),
      addressdetails: '1',
      zoom: '18',
      'accept-language': 'pt-BR'
    });
    const osmRes = await fetch(`https://nominatim.openstreetmap.org/reverse?${directQs.toString()}`);
    if (!osmRes.ok) {
      return { found: false, lat, lng, error: 'Não foi possível identificar o endereço deste ponto.' };
    }
    const json = await osmRes.json();
    const addr = json?.address || {};
    const rawCep = String(addr.postcode || '').replace(/\D/g, '').slice(0, 8);
    const formattedCep = rawCep.length === 8 ? `${rawCep.slice(0, 5)}-${rawCep.slice(5)}` : '';
    const road = String(addr.road || addr.pedestrian || addr.residential || addr.footway || '').trim();
    const houseNumber = String(addr.house_number || '').trim();
    const streetAddress = [road, houseNumber].filter(Boolean).join(', ');
    const bairro = String(addr.suburb || addr.neighbourhood || addr.quarter || addr.city_district || '').trim();
    const cidade = String(addr.city || addr.town || addr.village || addr.municipality || '').trim();
    const ufRaw = String(addr['ISO3166-2-lvl4'] || '').replace(/^BR-/i, '').trim().toUpperCase();
    const uf = /^[A-Z]{2}$/.test(ufRaw) ? ufRaw : String(addr.state_code || '').trim().toUpperCase().slice(0, 2);
    return {
      found: true,
      lat,
      lng,
      resolvedAddress: String(json?.display_name || ''),
      source: 'openstreetmap-reverse',
      cep: formattedCep,
      address: streetAddress,
      bairro,
      cidade,
      uf
    };
  } catch {
    return { found: false, lat, lng, error: 'Falha de conexão ao identificar endereço.' };
  }
}

export async function calculateRoutePath(
  points: Array<{ lat: number; lng: number }>
): Promise<RouteCalculationResult | null> {
  if (points.length < 2) return null;
  try {
    const res = await tryProxyFetch('/api/routes/calculate', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ points })
    });
    if (res?.ok) {
      const json = await res.json();
      if (json?.route) return json.route;
    }

    // Direct OSRM CORS fallback for static hosts (e.g. GitHub Pages)
    const coordStr = points.map(p => `${p.lng},${p.lat}`).join(';');
    const osrmRes = await fetch(
      `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=full&geometries=geojson&steps=false`
    );
    if (osrmRes.ok) {
      const json = await osrmRes.json();
      const route = json?.routes?.[0];
      if (route && Array.isArray(route.geometry?.coordinates)) {
        return {
          coordinates: route.geometry.coordinates.map(
            (pair: [number, number]) => [Number(pair[1]), Number(pair[0])] as [number, number]
          ),
          distanceMeters: Math.round(Number(route.distance || 0)),
          durationSeconds: Math.round(Number(route.duration || 0)),
          isFallback: false,
          legs: Array.isArray(route.legs)
            ? route.legs.map((leg: any) => ({
                distanceMeters: Math.round(Number(leg?.distance || 0)),
                durationSeconds: Math.round(Number(leg?.duration || 0))
              }))
            : []
        };
      }
    }
    return buildStraightFallbackClient(points);
  } catch {
    return buildStraightFallbackClient(points);
  }
}

export async function optimizeRouteOrder(
  points: Array<{ lat: number; lng: number }>
): Promise<{ order: number[]; isFallback: boolean } | null> {
  if (points.length < 3) return null;
  try {
    const res = await tryProxyFetch('/api/routes/optimize', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ points })
    });
    if (res?.ok) {
      const json = await res.json();
      if (Array.isArray(json?.order)) {
        return { order: json.order, isFallback: Boolean(json.isFallback) };
      }
    }

    // Direct OSRM Trip fallback (or local Nearest-Neighbor + 2-opt)
    try {
      const coordStr = points.map(p => `${p.lng},${p.lat}`).join(';');
      const tripRes = await fetch(
        `https://router.project-osrm.org/trip/v1/driving/${coordStr}?source=first&roundtrip=false`
      );
      if (tripRes.ok) {
        const json = await tripRes.json();
        const waypoints = json?.waypoints;
        if (Array.isArray(waypoints) && waypoints.length === points.length) {
          const order = waypoints
            .map((wp: any, origIdx: number) => ({ origIdx, tripIdx: Number(wp?.waypoint_index) }))
            .sort((a, b) => a.tripIdx - b.tripIdx)
            .map(x => x.origIdx);
          return { order, isFallback: false };
        }
      }
    } catch {
      // fall through to heuristic
    }
    return { order: optimizeOrderNearestNeighbor(points), isFallback: true };
  } catch {
    return { order: optimizeOrderNearestNeighbor(points), isFallback: true };
  }
}

export function buildGoogleMapsDirectionsUrl(
  departure: DeliveryDeparturePoint | null,
  stops: DeliveryRouteStop[]
): string {
  const located = stops.filter(s => typeof s.lat === 'number' && typeof s.lng === 'number');
  if (located.length === 0) return 'https://www.google.com/maps';

  const hasDepCoords = departure && typeof departure.lat === 'number' && typeof departure.lng === 'number';
  const origin = hasDepCoords
    ? `${departure.lat},${departure.lng}`
    : `${located[0].lat},${located[0].lng}`;
  const destination = `${located[located.length - 1].lat},${located[located.length - 1].lng}`;
  const middle = hasDepCoords ? located.slice(0, -1) : located.slice(1, -1);

  const params = new URLSearchParams({
    api: '1',
    origin,
    destination,
    travelmode: 'driving'
  });
  if (middle.length > 0) {
    params.set('waypoints', middle.slice(0, 9).map(s => `${s.lat},${s.lng}`).join('|'));
  }
  return `https://www.google.com/maps/dir/?${params.toString()}`;
}
