import React, { useEffect, useRef, useState } from 'react';
import L from 'leaflet';
import 'leaflet/dist/leaflet.css';
import {
  DeliveryDeparturePoint,
  DeliveryRouteStop,
  RouteCalculationResult,
  StopPriority
} from '../types';
import { shouldTryBackendProxy } from '../utils/apiClient';
import { esc } from '../utils/searchEngine';

export interface MapPickingTarget {
  kind: 'departure' | 'stop';
  id: string;
  label: string;
}

type MapStyleKey = 'osm' | 'voyager' | 'satellite';

interface RouteMapProps {
  departure: DeliveryDeparturePoint | null;
  stops: DeliveryRouteStop[];
  routePath: RouteCalculationResult | null;
  suggestedPath?: RouteCalculationResult | null;
  focusedStopId?: string | null;
  pickingTarget?: MapPickingTarget | null;
  onMapPick?: (lat: number, lng: number) => void;
  onCancelPick?: () => void;
  onStopSelect?: (stopId: string) => void;
  onMarkerDragEnd?: (kind: 'departure' | 'stop', id: string, lat: number, lng: number) => void;
  recenterSignal?: number;
}

const DEFAULT_CENTER: [number, number] = [-14.235, -51.9253];
const DEFAULT_ZOOM = 4;

const MAP_STYLE_OPTIONS: Array<{ key: MapStyleKey; label: string }> = [
  { key: 'osm', label: 'Ruas' },
  { key: 'voyager', label: 'Esri' },
  { key: 'satellite', label: 'Satélite' }
];

function getTileSources(
  style: MapStyleKey
): Array<{ url: string; attribution: string; maxZoom: number; referrerPolicy?: 'no-referrer' }> {
  const directOsm = {
    url: 'https://tile.openstreetmap.org/{z}/{x}/{y}.png',
    attribution: '&copy; OpenStreetMap',
    maxZoom: 19,
    referrerPolicy: 'no-referrer' as const
  };
  const directEsriStreet = {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/{z}/{y}/{x}',
    attribution: '&copy; Esri',
    maxZoom: 19,
    referrerPolicy: 'no-referrer' as const
  };
  const directEsriSat = {
    url: 'https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/{z}/{y}/{x}',
    attribution: '&copy; Esri',
    maxZoom: 19,
    referrerPolicy: 'no-referrer' as const
  };

  const proxyEnabled = shouldTryBackendProxy();
  if (style === 'voyager') {
    return proxyEnabled
      ? [
          { url: '/api/routes/tiles/voyager/{z}/{x}/{y}', attribution: '&copy; Esri', maxZoom: 19 },
          directEsriStreet,
          directOsm
        ]
      : [directEsriStreet, directOsm];
  }
  if (style === 'satellite') {
    return proxyEnabled
      ? [
          { url: '/api/routes/tiles/satellite/{z}/{x}/{y}', attribution: '&copy; Esri', maxZoom: 19 },
          directEsriSat,
          directEsriStreet
        ]
      : [directEsriSat, directEsriStreet];
  }
  return proxyEnabled
    ? [
        { url: '/api/routes/tiles/osm/{z}/{x}/{y}', attribution: '&copy; OpenStreetMap', maxZoom: 19 },
        directEsriStreet,
        directOsm
      ]
    : [directEsriStreet, directOsm];
}

function createPinIcon(
  label: string,
  variant: 'departure' | 'stop' | 'focused',
  priority?: StopPriority,
  scheduledTime?: string,
  offsetX = 0,
  offsetY = 0
): L.DivIcon {
  const isHigh = variant !== 'departure' && priority === 'alta';
  const bg =
    variant === 'departure'
      ? '#059669'
      : isHigh
      ? '#dc2626'
      : variant === 'focused'
      ? '#1d4ed8'
      : '#2563eb';
  const size = variant === 'focused' ? 34 : 30;
  const ring =
    variant === 'focused'
      ? '0 0 0 4px rgba(37,99,235,0.30),'
      : isHigh
      ? '0 0 0 3px rgba(220,38,38,0.28),'
      : '';
  const timeBadge =
    variant !== 'departure' && scheduledTime
      ? `<div style="
          position:absolute;
          top:${size - 3}px;
          left:50%;
          transform:translateX(-50%);
          background:#0f172a;
          color:#ffffff;
          font-size:9px;
          font-weight:800;
          padding:1px 4px;
          border-radius:4px;
          line-height:1.15;
          white-space:nowrap;
          border:1px solid #ffffff;
          box-shadow:0 2px 6px rgba(15,23,42,0.3);
        ">${esc(scheduledTime)}</div>`
      : '';

  return L.divIcon({
    className: 'sf-route-pin',
    html: `<div style="position:relative;width:${size}px;height:${size}px;">
      <div style="
        width:${size}px;
        height:${size}px;
        border-radius:9999px;
        background:${bg};
        color:#ffffff;
        font-weight:900;
        font-size:12px;
        border:2.5px solid #ffffff;
        box-shadow:${ring} 0 4px 12px rgba(15,23,42,0.30);
        display:flex;
        align-items:center;
        justify-content:center;
        line-height:1;
      ">${esc(label)}</div>
      ${timeBadge}
    </div>`,
    iconSize: [size, size],
    iconAnchor: [size / 2 - offsetX, size / 2 - offsetY],
    popupAnchor: [offsetX, offsetY - size / 2]
  });
}

interface PositionedStop {
  stop: DeliveryRouteStop;
  idx: number;
  lat: number;
  lng: number;
  offsetX: number;
  offsetY: number;
  isSpread: boolean;
}

/**
 * Fans out pins whose projected screen pixels are closer than thresholdPx so
 * numbered stop markers (1, 2, 4, ...) are never hidden behind one another.
 */
function computeSpreadOffsets(
  map: L.Map,
  departure: DeliveryDeparturePoint | null,
  stops: DeliveryRouteStop[]
): PositionedStop[] {
  const located = stops
    .map((stop, idx) => ({ stop, idx }))
    .filter(
      (entry): entry is { stop: DeliveryRouteStop; idx: number } =>
        typeof entry.stop.lat === 'number' && typeof entry.stop.lng === 'number'
    );

  const items = located.map(({ stop, idx }) => {
    const pt = map.latLngToContainerPoint([stop.lat as number, stop.lng as number]);
    return {
      stop,
      idx,
      lat: stop.lat as number,
      lng: stop.lng as number,
      px: pt.x,
      py: pt.y,
      offsetX: 0,
      offsetY: 0,
      isSpread: false
    };
  });

  const depPt =
    departure && typeof departure.lat === 'number' && typeof departure.lng === 'number'
      ? map.latLngToContainerPoint([departure.lat, departure.lng])
      : null;

  const THRESHOLD_PX = 34;
  const visited = new Set<number>();

  for (let i = 0; i < items.length; i++) {
    if (visited.has(i)) continue;
    const cluster: number[] = [i];
    visited.add(i);

    let queueIdx = 0;
    while (queueIdx < cluster.length) {
      const curr = items[cluster[queueIdx++]];
      for (let j = 0; j < items.length; j++) {
        if (visited.has(j)) continue;
        const dist = Math.hypot(curr.px - items[j].px, curr.py - items[j].py);
        if (dist < THRESHOLD_PX) {
          visited.add(j);
          cluster.push(j);
        }
      }
    }

    const overlapsDep =
      depPt !== null &&
      cluster.some(ci => Math.hypot(items[ci].px - depPt.x, items[ci].py - depPt.y) < THRESHOLD_PX);

    if (cluster.length === 1 && !overlapsDep) continue;

    // Sort cluster cleanly by stop number so pins appear in ascending clockwise order
    cluster.sort((a, b) => items[a].idx - items[b].idx);

    if (cluster.length === 1 && overlapsDep) {
      items[cluster[0]].offsetX = 32;
      items[cluster[0]].offsetY = -20;
      items[cluster[0]].isSpread = true;
      continue;
    }

    const count = cluster.length;
    const radius = Math.max(28, Math.min(54, 18 + count * 5.5));
    const startAngle = -Math.PI / 2;
    cluster.forEach((ci, k) => {
      const angle = startAngle + (2 * Math.PI * k) / count;
      items[ci].offsetX = Math.round(Math.cos(angle) * radius);
      items[ci].offsetY = Math.round(Math.sin(angle) * radius);
      items[ci].isSpread = true;
    });
  }

  return items.map(({ stop, idx, lat, lng, offsetX, offsetY, isSpread }) => ({
    stop,
    idx,
    lat,
    lng,
    offsetX,
    offsetY,
    isSpread
  }));
}

export const RouteMap: React.FC<RouteMapProps> = ({
  departure,
  stops,
  routePath,
  suggestedPath = null,
  focusedStopId,
  pickingTarget = null,
  onMapPick,
  onCancelPick,
  onStopSelect,
  onMarkerDragEnd,
  recenterSignal = 0
}) => {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const mapRef = useRef<L.Map | null>(null);
  const tileLayerRef = useRef<L.TileLayer | null>(null);
  const layerGroupRef = useRef<L.LayerGroup | null>(null);
  const lastBoundsKeyRef = useRef<string>('');
  const pickingRef = useRef<MapPickingTarget | null>(null);
  const onMapPickRef = useRef<((lat: number, lng: number) => void) | undefined>(onMapPick);
  const [mapStyle, setMapStyle] = useState<MapStyleKey>('osm');
  const [tileWarning, setTileWarning] = useState(false);
  const [zoomVersion, setZoomVersion] = useState(0);

  useEffect(() => {
    pickingRef.current = pickingTarget;
    const container = mapRef.current?.getContainer();
    if (!container) return;
    if (pickingTarget) {
      L.DomUtil.addClass(container, 'leaflet-crosshair');
    } else {
      L.DomUtil.removeClass(container, 'leaflet-crosshair');
    }
  }, [pickingTarget]);

  useEffect(() => {
    onMapPickRef.current = onMapPick;
  }, [onMapPick]);

  // Initialize Leaflet map once
  useEffect(() => {
    const el = containerRef.current;
    if (!el || mapRef.current) return;

    const map = L.map(el, {
      center: DEFAULT_CENTER,
      zoom: DEFAULT_ZOOM,
      zoomControl: true
    });

    map.on('click', (e: L.LeafletMouseEvent) => {
      if (pickingRef.current && onMapPickRef.current) {
        onMapPickRef.current(e.latlng.lat, e.latlng.lng);
      }
    });

    map.on('zoomend', () => {
      setZoomVersion(v => v + 1);
    });

    const group = L.layerGroup().addTo(map);
    mapRef.current = map;
    layerGroupRef.current = group;

    const invalidate = () => {
      try {
        map.invalidateSize({ animate: false });
      } catch {
        // ignore if already removed
      }
    };

    const timer1 = window.setTimeout(invalidate, 80);
    const timer2 = window.setTimeout(invalidate, 350);
    window.addEventListener('resize', invalidate);

    let observer: ResizeObserver | null = null;
    if (typeof ResizeObserver !== 'undefined') {
      observer = new ResizeObserver(() => invalidate());
      observer.observe(el);
    }

    return () => {
      window.clearTimeout(timer1);
      window.clearTimeout(timer2);
      window.removeEventListener('resize', invalidate);
      observer?.disconnect();
      map.remove();
      mapRef.current = null;
      tileLayerRef.current = null;
      layerGroupRef.current = null;
    };
  }, []);

  // Attach / switch tile layer with automatic fallback on errors
  useEffect(() => {
    const map = mapRef.current;
    if (!map) return;

    let disposed = false;
    let sourceIdx = 0;
    const sources = getTileSources(mapStyle);

    const mountSource = (idx: number) => {
      if (disposed || !mapRef.current) return;
      if (tileLayerRef.current) {
        map.removeLayer(tileLayerRef.current);
        tileLayerRef.current = null;
      }

      const src = sources[idx];
      let errorCount = 0;
      let loadedAny = false;

      const options: L.TileLayerOptions = {
        attribution: src.attribution,
        maxZoom: src.maxZoom
      };
      if (src.referrerPolicy) {
        options.referrerPolicy = src.referrerPolicy;
      }

      const layer = L.tileLayer(src.url, options);

      layer.on('tileload', () => {
        loadedAny = true;
        errorCount = 0;
        if (!disposed) setTileWarning(false);
      });

      layer.on('tileerror', () => {
        errorCount += 1;
        if (errorCount >= 3 && !loadedAny && !disposed) {
          if (sourceIdx + 1 < sources.length) {
            sourceIdx += 1;
            mountSource(sourceIdx);
          } else {
            setTileWarning(true);
          }
        }
      });

      layer.addTo(map);
      tileLayerRef.current = layer;
      map.invalidateSize({ animate: false });
    };

    setTileWarning(false);
    mountSource(0);

    return () => {
      disposed = true;
      if (tileLayerRef.current && mapRef.current) {
        mapRef.current.removeLayer(tileLayerRef.current);
        tileLayerRef.current = null;
      }
    };
  }, [mapStyle]);

  // Re-render markers, polylines, suggested route overlay & zoom-aware spread for nearby pins
  useEffect(() => {
    const map = mapRef.current;
    const group = layerGroupRef.current;
    if (!map || !group) return;

    group.clearLayers();

    const coordPoints: Array<[number, number]> = [];
    if (departure && typeof departure.lat === 'number' && typeof departure.lng === 'number') {
      coordPoints.push([departure.lat, departure.lng]);
    }
    stops.forEach(s => {
      if (typeof s.lat === 'number' && typeof s.lng === 'number') {
        coordPoints.push([s.lat, s.lng]);
      }
    });

    // Fit bounds first so spread offsets are calculated at the target zoom level
    const boundsKey = `${recenterSignal}|${coordPoints.map(p => `${p[0].toFixed(4)},${p[1].toFixed(4)}`).join(';')}`;
    if (coordPoints.length > 0 && boundsKey !== lastBoundsKeyRef.current) {
      lastBoundsKeyRef.current = boundsKey;
      if (coordPoints.length === 1) {
        map.setView(coordPoints[0], 14, { animate: false });
      } else {
        const bounds = L.latLngBounds(coordPoints);
        map.fitBounds(bounds, { padding: [54, 54], maxZoom: 15, animate: false });
      }
      map.invalidateSize({ animate: false });
    }

    // 1. Current route polyline
    if (routePath && Array.isArray(routePath.coordinates) && routePath.coordinates.length >= 2) {
      L.polyline(routePath.coordinates, {
        color: routePath.isFallback ? '#64748b' : '#2563eb',
        weight: routePath.isFallback ? 3 : 5,
        opacity: routePath.isFallback ? 0.78 : suggestedPath ? 0.45 : 0.88,
        dashArray: routePath.isFallback ? '8 8' : undefined,
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(group);
    } else {
      const simpleLine: Array<[number, number]> = [];
      if (departure && typeof departure.lat === 'number' && typeof departure.lng === 'number') {
        simpleLine.push([departure.lat, departure.lng]);
      }
      stops.forEach(s => {
        if (typeof s.lat === 'number' && typeof s.lng === 'number') {
          simpleLine.push([s.lat, s.lng]);
        }
      });
      if (simpleLine.length >= 2) {
        L.polyline(simpleLine, {
          color: '#64748b',
          weight: 3,
          opacity: 0.7,
          dashArray: '6 8'
        }).addTo(group);
      }
    }

    // 1B. Optional suggested alternate faster route polyline (emerald dashed overlay)
    if (suggestedPath && Array.isArray(suggestedPath.coordinates) && suggestedPath.coordinates.length >= 2) {
      L.polyline(suggestedPath.coordinates, {
        color: '#059669',
        weight: 4.5,
        opacity: 0.92,
        dashArray: '10 7',
        lineCap: 'round',
        lineJoin: 'round'
      }).addTo(group);
    }

    // 2. Departure marker
    if (departure && typeof departure.lat === 'number' && typeof departure.lng === 'number') {
      const pos: [number, number] = [departure.lat, departure.lng];
      const depMarker = L.marker(pos, {
        icon: createPinIcon('P', 'departure'),
        draggable: Boolean(onMarkerDragEnd),
        title: `Saída: ${departure.label || 'Ponto de Partida'}`,
        zIndexOffset: 250
      });

      const depPopup = `
        <div style="min-width:190px;font-family:Inter,Arial,sans-serif;">
          <div style="font-size:10px;font-weight:900;text-transform:uppercase;color:#059669;letter-spacing:0.04em;">Ponto de Partida</div>
          <div style="font-size:13px;font-weight:800;color:#0f172a;margin-top:2px;">${esc(departure.label || 'Depósito / Saída')}</div>
          ${departure.address ? `<div style="font-size:11px;color:#475569;margin-top:3px;">${esc(departure.address)}</div>` : ''}
          ${departure.cep ? `<div style="font-size:11px;color:#64748b;margin-top:2px;">CEP: ${esc(departure.cep)}</div>` : ''}
          <div style="font-size:10px;color:#94a3b8;margin-top:4px;">Arraste o pino para ajustar manualmente</div>
        </div>
      `;
      depMarker.bindPopup(depPopup);
      depMarker.on('dragend', () => {
        const ll = depMarker.getLatLng();
        onMarkerDragEnd?.('departure', 'departure', ll.lat, ll.lng);
      });
      depMarker.addTo(group);
    }

    // 3. Stop markers with automatic fan-out offset when pins overlap at current zoom
    const positionedStops = computeSpreadOffsets(map, departure, stops);
    positionedStops.forEach(({ stop, idx, lat, lng, offsetX, offsetY, isSpread }) => {
      const pos: [number, number] = [lat, lng];
      const isFocused = focusedStopId === stop.id;

      // Draw tiny anchor dot + guide line back to the exact geographic location when fanned out
      if (isSpread) {
        const originPt = map.latLngToContainerPoint(pos);
        const targetLatLng = map.containerPointToLatLng([originPt.x + offsetX, originPt.y + offsetY]);
        L.polyline([pos, targetLatLng], {
          color: stop.priority === 'alta' ? '#dc2626' : '#1e40af',
          weight: 1.8,
          opacity: 0.72,
          dashArray: '3 3',
          interactive: false
        }).addTo(group);
        L.circleMarker(pos, {
          radius: 4,
          fillColor: stop.priority === 'alta' ? '#dc2626' : '#2563eb',
          color: '#ffffff',
          weight: 1.5,
          fillOpacity: 1,
          interactive: false
        }).addTo(group);
      }

      const marker = L.marker(pos, {
        icon: createPinIcon(
          String(idx + 1),
          isFocused ? 'focused' : 'stop',
          stop.priority,
          stop.scheduledTime,
          offsetX,
          offsetY
        ),
        draggable: Boolean(onMarkerDragEnd),
        title: `${idx + 1}. ${stop.name}${stop.scheduledTime ? ` (${stop.scheduledTime})` : ''}`,
        zIndexOffset: isFocused ? 600 : stop.priority === 'alta' ? 400 : 100 + idx
      });

      const fullAddr = [stop.address, stop.bairro, [stop.cidade, stop.uf].filter(Boolean).join(' - ')]
        .filter(Boolean)
        .join(', ');
      const mapsUrl = `https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(`${lat},${lng}`)}`;
      const priorityBadge =
        stop.priority === 'alta'
          ? `<span style="background:#fee2e2;color:#b91c1c;font-size:9px;font-weight:900;padding:1px 5px;border-radius:4px;">ALTA</span>`
          : stop.priority === 'baixa'
          ? `<span style="background:#f1f5f9;color:#475569;font-size:9px;font-weight:800;padding:1px 5px;border-radius:4px;">BAIXA</span>`
          : '';
      const timeBadge = stop.scheduledTime
        ? `<span style="background:#e0f2fe;color:#0369a1;font-size:9.5px;font-weight:800;padding:1px 5px;border-radius:4px;">⏰ ${esc(stop.scheduledTime)}</span>`
        : '';

      const popupHtml = `
        <div style="min-width:215px;font-family:Inter,Arial,sans-serif;">
          <div style="display:flex;align-items:center;gap:5px;flex-wrap:wrap;">
            <span style="font-size:10px;font-weight:900;text-transform:uppercase;color:#2563eb;letter-spacing:0.04em;">
              Parada ${idx + 1}${stop.code ? ` · ${esc(stop.code)}` : ''}
            </span>
            ${priorityBadge}
            ${timeBadge}
          </div>
          <div style="font-size:13px;font-weight:800;color:#0f172a;margin-top:3px;">${esc(stop.name)}</div>
          ${stop.cnpj ? `<div style="font-size:10.5px;color:#475569;margin-top:2px;">CNPJ: ${esc(stop.cnpj)}</div>` : ''}
          ${fullAddr ? `<div style="font-size:11px;color:#334155;margin-top:4px;">${esc(fullAddr)}</div>` : ''}
          ${stop.cep ? `<div style="font-size:11px;color:#64748b;margin-top:2px;">CEP: ${esc(stop.cep)}</div>` : ''}
          ${stop.obs ? `<div style="font-size:10.5px;color:#b45309;margin-top:4px;background:#fffbeb;padding:3px 6px;border-radius:4px;">Obs: ${esc(stop.obs)}</div>` : ''}
          <div style="margin-top:6px;display:flex;align-items:center;justify-content:space-between;gap:8px;">
            <a href="${mapsUrl}" target="_blank" rel="noopener noreferrer" style="font-size:11px;font-weight:700;color:#2563eb;text-decoration:none;">Abrir no Maps ↗</a>
            <span style="font-size:9.5px;color:#94a3b8;">Arraste para ajustar</span>
          </div>
        </div>
      `;
      marker.bindPopup(popupHtml);
      marker.on('click', () => {
        if (!pickingRef.current) onStopSelect?.(stop.id);
      });
      marker.on('dragend', () => {
        const ll = marker.getLatLng();
        onMarkerDragEnd?.('stop', stop.id, ll.lat, ll.lng);
      });
      marker.addTo(group);

      if (isFocused) {
        map.panTo(pos, { animate: true, duration: 0.35 });
      }
    });
  }, [
    departure,
    stops,
    routePath,
    suggestedPath,
    focusedStopId,
    onStopSelect,
    onMarkerDragEnd,
    recenterSignal,
    zoomVersion
  ]);

  return (
    <div className="relative w-full h-full min-h-[360px] rounded-xl overflow-hidden bg-slate-200 dark:bg-slate-800">
      <div
        ref={containerRef}
        className="absolute inset-0"
        aria-label="Mapa de rotas de entrega OpenStreetMap"
      />

      {/* Compact map layer switcher */}
      <div className="absolute top-2.5 right-2.5 z-[1000] flex items-center bg-white/95 dark:bg-slate-900/95 border border-slate-300/90 dark:border-slate-700 rounded-lg shadow-sm overflow-hidden">
        {MAP_STYLE_OPTIONS.map(opt => (
          <button
            key={opt.key}
            type="button"
            onClick={() => setMapStyle(opt.key)}
            className={`px-2.5 py-1 text-[10.5px] font-bold transition cursor-pointer ${
              mapStyle === opt.key
                ? 'bg-blue-600 text-white'
                : 'text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
            }`}
          >
            {opt.label}
          </button>
        ))}
      </div>

      {/* Legend hint when suggested route overlay is visible */}
      {suggestedPath && !pickingTarget && (
        <div className="absolute bottom-7 left-2.5 z-[1000] bg-white/95 dark:bg-slate-900/95 border border-slate-300 dark:border-slate-700 rounded-lg px-2.5 py-1 shadow-sm flex items-center gap-3 text-[10px] font-bold text-slate-700 dark:text-slate-200">
          <span className="inline-flex items-center gap-1">
            <span className="w-3.5 h-1 rounded bg-blue-600/60 inline-block" /> Atual
          </span>
          <span className="inline-flex items-center gap-1">
            <span className="w-3.5 h-0.5 border-t-2 border-dashed border-emerald-600 inline-block" /> Sugerida
          </span>
        </div>
      )}

      {tileWarning && !pickingTarget && (
        <div className="absolute bottom-7 left-1/2 -translate-x-1/2 z-[1000] bg-amber-50/95 dark:bg-amber-950/95 text-amber-900 dark:text-amber-200 border border-amber-300 dark:border-amber-700 px-3 py-1.5 rounded-lg shadow-md text-[11px] font-semibold flex items-center gap-2">
          <span>Não foi possível carregar o mapa base agora.</span>
          <button
            type="button"
            onClick={() => setMapStyle(prev => (prev === 'osm' ? 'voyager' : 'osm'))}
            className="underline font-black cursor-pointer"
          >
            Tentar outra camada
          </button>
        </div>
      )}

      {pickingTarget && (
        <div className="absolute top-3 left-1/2 -translate-x-1/2 z-[1000] max-w-[calc(100%-24px)] bg-slate-900/95 text-white px-3.5 py-2 rounded-xl shadow-xl border border-white/15 flex items-center gap-3 text-xs">
          <span
            className={`w-2.5 h-2.5 rounded-full shrink-0 animate-pulse ${
              pickingTarget.kind === 'departure' ? 'bg-emerald-400' : 'bg-blue-400'
            }`}
          />
          <span className="font-semibold truncate">
            Clique no ponto exato no mapa para:{' '}
            <strong className="font-black text-white">{pickingTarget.label}</strong>
          </span>
          {onCancelPick && (
            <button
              type="button"
              onClick={onCancelPick}
              className="px-2 py-0.5 rounded-md bg-white/15 hover:bg-white/25 text-white font-bold text-[11px] shrink-0 cursor-pointer"
            >
              Cancelar
            </button>
          )}
        </div>
      )}
    </div>
  );
};
