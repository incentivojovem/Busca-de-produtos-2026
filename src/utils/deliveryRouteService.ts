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

export function createNewRouteObject(
  name: string,
  userEmail: string,
  departure?: DeliveryDeparturePoint
): DeliveryRoute {
  const nowIso = new Date().toISOString();
  const baseDeparture = departure || readLastDeparturePoint();
  return {
    id: `rota_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
    name: String(name || `Rota ${new Date().toLocaleDateString('pt-BR')}`).trim().slice(0, 140),
    dateKey: buildTodayDateKey(),
    driverName: '',
    vehiclePlate: '',
    vehicleHelper: '',
    notes: '',
    departure: {
      label: baseDeparture.label || 'Depósito / Distribuidora',
      address: baseDeparture.address || '',
      cep: formatCep(baseDeparture.cep || ''),
      lat: baseDeparture.lat ?? null,
      lng: baseDeparture.lng ?? null,
      resolvedAddress: baseDeparture.resolvedAddress || ''
    },
    stops: [],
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
      geocodeStatus: s.lat && s.lng ? 'found' : s.geocodeStatus || 'idle',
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
    if (!res || !res.ok) {
      return { found: false, error: 'Serviço de geolocalização indisponível no momento.' };
    }
    const json = (await res.json()) as GeocodeResponse;
    if (json.found && typeof json.lat === 'number' && typeof json.lng === 'number') {
      writeLocalGeoCache(key, json);
    }
    return json;
  } catch {
    return { found: false, error: 'Falha de conexão ao buscar coordenadas.' };
  }
}

export async function reverseGeocodeLocation(lat: number, lng: number): Promise<GeocodeResponse> {
  try {
    const qs = new URLSearchParams({ lat: String(lat), lng: String(lng) });
    const res = await tryProxyFetch(`/api/routes/reverse-geocode?${qs.toString()}`);
    if (!res || !res.ok) {
      return { found: false, lat, lng, error: 'Não foi possível identificar o endereço deste ponto.' };
    }
    return (await res.json()) as GeocodeResponse;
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
    if (!res || !res.ok) return null;
    const json = await res.json();
    return json?.route || null;
  } catch {
    return null;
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
    if (!res || !res.ok) return null;
    const json = await res.json();
    if (Array.isArray(json?.order)) {
      return { order: json.order, isFallback: Boolean(json.isFallback) };
    }
    return null;
  } catch {
    return null;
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
