import React, { useState, useEffect, useMemo, useCallback, useRef, useDeferredValue } from 'react';
import {
  ArrowLeft,
  Route as RouteIcon,
  Plus,
  Trash2,
  Save,
  Printer,
  MapPin,
  Search,
  ChevronUp,
  ChevronDown,
  Sparkles,
  Crosshair,
  RefreshCw,
  CheckCircle2,
  AlertCircle,
  Loader2,
  History,
  Truck,
  User,
  Edit3,
  ExternalLink,
  X,
  Clock,
  ArrowUpDown,
  Undo2,
  Eye,
  EyeOff
} from 'lucide-react';
import {
  DataRow,
  DeliveryDeparturePoint,
  DeliveryRoute,
  DeliveryRouteStop,
  PendingRouteFromHistory,
  RouteCalculationResult,
  StopPriority
} from '../types';
import {
  buildClientSearchIndex,
  getClientCode,
  searchIndexedClients,
  valueByLabels
} from '../utils/searchEngine';
import {
  buildGoogleMapsDirectionsUrl,
  buildStopFromClientRecord,
  calculateRoutePath,
  formatCep,
  formatDistanceKm,
  formatDurationPt,
  geocodeLocation,
  optimizeRouteOrder,
  readLastDeparturePoint,
  reverseGeocodeLocation,
  saveLastDeparturePoint
} from '../utils/deliveryRouteService';
import { RouteMap, MapPickingTarget } from './RouteMap';
import { RomaneioPrintModal } from './RomaneioPrintModal';

interface RotasEntregaViewProps {
  isAdmin: boolean;
  userEmail: string;
  clients: DataRow[];
  clientHeaders: string[];
  routes: DeliveryRoute[];
  activeRouteId: string | null;
  onSelectRoute: (routeId: string) => void;
  onCreateRoute: (
    name: string,
    departure: DeliveryDeparturePoint,
    options?: {
      dateKey?: string;
      stops?: DeliveryRouteStop[];
      notes?: string;
    }
  ) => Promise<void>;
  onSaveRoute: (route: DeliveryRoute) => Promise<void>;
  onDeleteRoute: (routeId: string) => Promise<void>;
  onEditClientCep: (clientRow: DataRow) => void;
  onBack: () => void;
  onToast: (msg: string) => void;
  pendingRouteFromHistory?: PendingRouteFromHistory | null;
  onClearPendingRouteFromHistory?: () => void;
}

export const RotasEntregaView: React.FC<RotasEntregaViewProps> = ({
  isAdmin,
  userEmail,
  clients,
  clientHeaders,
  routes,
  activeRouteId,
  onSelectRoute,
  onCreateRoute,
  onSaveRoute,
  onDeleteRoute,
  onEditClientCep,
  onBack,
  onToast,
  pendingRouteFromHistory = null,
  onClearPendingRouteFromHistory
}) => {
  const activeRoute = useMemo(
    () => routes.find(r => r.id === activeRouteId) || routes[0] || null,
    [routes, activeRouteId]
  );

  const [draft, setDraft] = useState<DeliveryRoute | null>(activeRoute);
  const [dirty, setDirty] = useState(false);
  const [saving, setSaving] = useState(false);
  const [routePath, setRoutePath] = useState<RouteCalculationResult | null>(null);
  const [calculatingPath, setCalculatingPath] = useState(false);
  const [optimizing, setOptimizing] = useState(false);
  const [geocodingDep, setGeocodingDep] = useState(false);
  const [geocodingAll, setGeocodingAll] = useState(false);
  const [focusedStopId, setFocusedStopId] = useState<string | null>(null);
  const [recenterSignal, setRecenterSignal] = useState(0);
  const [showRomaneio, setShowRomaneio] = useState(false);
  const [quickQuery, setQuickQuery] = useState('');
  const deferredQuickQuery = useDeferredValue(quickQuery);
  const [showNewRouteModal, setShowNewRouteModal] = useState(false);
  const [newRouteName, setNewRouteName] = useState('');
  const [lastDeparture, setLastDeparture] = useState<DeliveryDeparturePoint>(() =>
    readLastDeparturePoint()
  );
  const [dragIndex, setDragIndex] = useState<number | null>(null);
  const [departureOpen, setDepartureOpen] = useState(true);
  const [pickingTarget, setPickingTarget] = useState<MapPickingTarget | null>(null);
  const [suggestedOrder, setSuggestedOrder] = useState<{
    stops: DeliveryRouteStop[];
    routePath: RouteCalculationResult;
    keepHighFirst: boolean;
    distanceSavedMeters: number;
    durationSavedSeconds: number;
    isSameOrder: boolean;
  } | null>(null);
  const [suggesting, setSuggesting] = useState(false);
  const [showSuggestedOnMap, setShowSuggestedOnMap] = useState(true);
  const [keepHighPriorityFirst, setKeepHighPriorityFirst] = useState(true);
  const [previousStopsSnapshot, setPreviousStopsSnapshot] = useState<DeliveryRouteStop[] | null>(null);
  const autoGeocodeInFlightRef = useRef<Set<string>>(new Set());
  const [selectedHistoryStopIds, setSelectedHistoryStopIds] = useState<string[]>([]);
  const lastHistoryNonceRef = useRef<number>(0);

  useEffect(() => {
    if (!isAdmin || !pendingRouteFromHistory) return;
    if (pendingRouteFromHistory.nonce === lastHistoryNonceRef.current) return;
    lastHistoryNonceRef.current = pendingRouteFromHistory.nonce;
    setNewRouteName(pendingRouteFromHistory.suggestedName);
    setSelectedHistoryStopIds(pendingRouteFromHistory.stops.map(s => s.id));
    setLastDeparture(readLastDeparturePoint());
    setShowNewRouteModal(true);
  }, [isAdmin, pendingRouteFromHistory]);

  const closeNewRouteModal = useCallback(() => {
    setShowNewRouteModal(false);
    setSelectedHistoryStopIds([]);
    onClearPendingRouteFromHistory?.();
  }, [onClearPendingRouteFromHistory]);

  // Allow cancelling map pick mode with Escape key
  useEffect(() => {
    if (!pickingTarget) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') setPickingTarget(null);
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [pickingTarget]);

  // Sync draft when switching routes (or when parent updates active route stops from search bar)
  useEffect(() => {
    if (!activeRoute) {
      setDraft(null);
      setDirty(false);
      setRoutePath(null);
      return;
    }
    setDraft(prev => {
      if (!prev || prev.id !== activeRoute.id) {
        setDirty(false);
        return activeRoute;
      }
      // If active route changed remotely / from main search bar (different updatedAt) and not dirty, refresh
      if (!dirty && prev.updatedAt !== activeRoute.updatedAt) {
        return activeRoute;
      }
      // Also merge newly added stops from main search bar even if user had unsaved edits
      if (activeRoute.stops.length !== prev.stops.length) {
        const prevIds = new Set(prev.stops.map(s => s.id));
        const added = activeRoute.stops.filter(s => !prevIds.has(s.id));
        if (added.length > 0 && activeRoute.updatedAt !== prev.updatedAt) {
          return { ...prev, stops: [...prev.stops, ...added], updatedAt: activeRoute.updatedAt };
        }
      }
      return prev;
    });
  }, [activeRoute, dirty]);

  // Unified pre-indexed client search inside Routes view (fast & conflict-free)
  const clientSearchIndex = useMemo(
    () => buildClientSearchIndex(clients, clientHeaders),
    [clients, clientHeaders]
  );

  const quickSearchResult = useMemo(
    () => searchIndexedClients(clientSearchIndex, deferredQuickQuery, 25),
    [clientSearchIndex, deferredQuickQuery]
  );

  // Build ordered coordinate list for route polyline calculation
  const orderedCoordPoints = useMemo(() => {
    if (!draft) return [];
    const pts: Array<{ lat: number; lng: number }> = [];
    if (
      draft.departure &&
      typeof draft.departure.lat === 'number' &&
      typeof draft.departure.lng === 'number'
    ) {
      pts.push({ lat: draft.departure.lat, lng: draft.departure.lng });
    }
    draft.stops.forEach(s => {
      if (typeof s.lat === 'number' && typeof s.lng === 'number') {
        pts.push({ lat: s.lat, lng: s.lng });
      }
    });
    return pts;
  }, [draft]);

  const coordSignature = useMemo(
    () => orderedCoordPoints.map(p => `${p.lat.toFixed(5)},${p.lng.toFixed(5)}`).join('|'),
    [orderedCoordPoints]
  );

  // Recalculate street route polyline via OSRM whenever located points change
  useEffect(() => {
    let cancelled = false;
    if (orderedCoordPoints.length < 2) {
      setRoutePath(null);
      return;
    }

    setCalculatingPath(true);
    const timer = window.setTimeout(async () => {
      const calc = await calculateRoutePath(orderedCoordPoints);
      if (cancelled) return;
      setRoutePath(calc);
      setCalculatingPath(false);
      if (calc) {
        setDraft(prev =>
          prev
            ? {
                ...prev,
                totalDistanceMeters: calc.distanceMeters,
                totalDurationSeconds: calc.durationSeconds
              }
            : prev
        );
      }
    }, 280);

    return () => {
      cancelled = true;
      window.clearTimeout(timer);
    };
  }, [coordSignature]);

  // Locate a single stop via backend geocoding proxy
  const geocodeSingleStop = useCallback(async (stop: DeliveryRouteStop) => {
    setDraft(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        stops: prev.stops.map(s => (s.id === stop.id ? { ...s, geocodeStatus: 'loading' } : s))
      };
    });

    const res = await geocodeLocation({
      cep: stop.cep,
      endereco: stop.address,
      bairro: stop.bairro,
      cidade: stop.cidade,
      uf: stop.uf,
      cnpj: stop.cnpj
    });

    setDraft(prev => {
      if (!prev) return prev;
      return {
        ...prev,
        stops: prev.stops.map(s => {
          if (s.id !== stop.id) return s;
          if (res.found && typeof res.lat === 'number' && typeof res.lng === 'number') {
            return {
              ...s,
              lat: res.lat,
              lng: res.lng,
              cep: s.cep || res.cep || '',
              address: s.address || res.address || '',
              bairro: s.bairro || res.bairro || '',
              cidade: s.cidade || res.cidade || '',
              uf: s.uf || res.uf || '',
              geocodeStatus: 'found',
              geocodeSource: res.source || 'openstreetmap',
              resolvedAddress: res.resolvedAddress || ''
            };
          }
          return {
            ...s,
            geocodeStatus: 'not_found'
          };
        })
      };
    });
    setDirty(true);
    return res.found;
  }, []);

  // Automatically geocode any newly added stop that is still 'idle' (no coordinates yet)
  useEffect(() => {
    if (!draft) return;
    const nextIdle = draft.stops.find(
      s =>
        (s.geocodeStatus === 'idle' || !s.geocodeStatus) &&
        (typeof s.lat !== 'number' || typeof s.lng !== 'number') &&
        !autoGeocodeInFlightRef.current.has(s.id) &&
        (s.cep || s.address || s.cidade || s.cnpj)
    );
    if (!nextIdle) return;

    const timer = window.setTimeout(async () => {
      if (autoGeocodeInFlightRef.current.has(nextIdle.id)) return;
      autoGeocodeInFlightRef.current.add(nextIdle.id);
      await geocodeSingleStop(nextIdle);
    }, 350);

    return () => window.clearTimeout(timer);
  }, [draft, geocodeSingleStop]);

  // Also keep stop addresses/CEP in sync if user edits a client's CEP in RecordModal
  const handleSyncStopFromClient = (stop: DeliveryRouteStop) => {
    const match = clients.find(
      c =>
        (stop.clientDocId && c._docId === stop.clientDocId) ||
        (stop.code && getClientCode(c, clientHeaders) === stop.code)
    );
    if (!match) {
      onToast('Cliente não localizado na base local para edição.');
      return;
    }
    onEditClientCep(match);
  };

  // Refresh coordinates when a client record changes CEP in `clients`
  useEffect(() => {
    if (!draft || draft.stops.length === 0) return;
    let changed = false;
    const nextStops = draft.stops.map(stop => {
      const match = clients.find(
        c =>
          (stop.clientDocId && c._docId === stop.clientDocId) ||
          (stop.code && getClientCode(c, clientHeaders) === stop.code)
      );
      if (!match) return stop;
      const latestCep = formatCep(valueByLabels(match, ['CEP', 'Cep', 'cep', 'Código Postal']));
      const latestAddr = valueByLabels(match, ['Endereço', 'ENDEREÇO', 'ENDERECO', 'Logradouro', 'Rua']);
      const latestBairro = valueByLabels(match, ['Bairro', 'BAIRRO']);
      const latestCidade = valueByLabels(match, ['Cidade', 'CIDADE', 'Município']);
      const latestUf = valueByLabels(match, ['UF', 'Estado']).toUpperCase();

      if (
        (latestCep && latestCep !== stop.cep) ||
        (latestAddr && latestAddr !== stop.address) ||
        (latestCidade && latestCidade !== stop.cidade)
      ) {
        changed = true;
        autoGeocodeInFlightRef.current.delete(stop.id);
        return {
          ...stop,
          cep: latestCep || stop.cep,
          address: latestAddr || stop.address,
          bairro: latestBairro || stop.bairro,
          cidade: latestCidade || stop.cidade,
          uf: latestUf || stop.uf,
          lat: null,
          lng: null,
          geocodeStatus: 'idle' as const
        };
      }
      return stop;
    });

    if (changed) {
      setDraft(prev => (prev ? { ...prev, stops: nextStops } : prev));
      setDirty(true);
    }
  }, [clients, clientHeaders]);

  const handleGeocodeDeparture = async (overrideDep?: DeliveryDeparturePoint) => {
    if (!draft) return;
    const dep = overrideDep || draft.departure;
    if (!dep.cep && !dep.address) {
      onToast('Informe o endereço ou CEP do ponto de partida.');
      return;
    }
    setGeocodingDep(true);
    const res = await geocodeLocation({
      cep: dep.cep,
      endereco: dep.address,
      q: !dep.cep && dep.address ? dep.address : undefined
    });
    setGeocodingDep(false);

    if (!res.found || typeof res.lat !== 'number' || typeof res.lng !== 'number') {
      onToast(res.error || 'Ponto de partida não encontrado no mapa.');
      return;
    }

    const updatedDep: DeliveryDeparturePoint = {
      ...dep,
      cep: dep.cep || res.cep || '',
      address: dep.address || res.address || '',
      lat: res.lat,
      lng: res.lng,
      resolvedAddress: res.resolvedAddress || ''
    };
    saveLastDeparturePoint(updatedDep);
    setLastDeparture(updatedDep);
    setDraft(prev => (prev ? { ...prev, departure: updatedDep } : prev));
    setDirty(true);
    setRecenterSignal(x => x + 1);
    onToast('Ponto de partida localizado e salvo como última saída usada!');
  };

  const handleApplyLastDeparture = () => {
    const remembered = readLastDeparturePoint();
    if (!remembered.address && !remembered.cep) {
      onToast('Nenhuma partida anterior salva ainda.');
      return;
    }
    setLastDeparture(remembered);
    setDraft(prev => (prev ? { ...prev, departure: { ...remembered } } : prev));
    setDirty(true);
    setRecenterSignal(x => x + 1);
    onToast('Último ponto de partida aplicado nesta rota.');
  };

  const handleGeocodeAllPending = async () => {
    if (!draft) return;
    const pending = draft.stops.filter(s => typeof s.lat !== 'number' || typeof s.lng !== 'number');
    if (pending.length === 0) {
      onToast('Todas as paradas já estão localizadas no mapa.');
      return;
    }
    setGeocodingAll(true);
    let okCount = 0;
    for (const stop of pending) {
      const ok = await geocodeSingleStop(stop);
      if (ok) okCount++;
      await new Promise(r => window.setTimeout(r, 450));
    }
    setGeocodingAll(false);
    setRecenterSignal(x => x + 1);
    onToast(`${okCount} de ${pending.length} parada(s) localizada(s) no mapa.`);
  };

  const handleAddClientStop = (record: DataRow) => {
    if (!draft) {
      onToast(isAdmin ? 'Crie uma rota primeiro para adicionar clientes.' : 'Nenhuma rota aberta no momento.');
      return;
    }
    const code = getClientCode(record, clientHeaders);
    const exists = draft.stops.some(
      s => (record._docId && s.clientDocId === record._docId) || (code && s.code === code)
    );
    if (exists) {
      onToast('Este cliente já está nesta rota.');
      return;
    }
    const stop = buildStopFromClientRecord(record, clientHeaders);
    setDraft(prev => (prev ? { ...prev, stops: [...prev.stops, stop] } : prev));
    setDirty(true);
    setQuickQuery('');
    setFocusedStopId(stop.id);
    onToast(`${stop.name} adicionado à rota.`);
  };

  const handleMoveStop = (index: number, direction: -1 | 1) => {
    setDraft(prev => {
      if (!prev) return prev;
      const target = index + direction;
      if (target < 0 || target >= prev.stops.length) return prev;
      const next = [...prev.stops];
      const [item] = next.splice(index, 1);
      next.splice(target, 0, item);
      return { ...prev, stops: next };
    });
    setDirty(true);
  };

  const handleDropStop = (dropIndex: number) => {
    if (dragIndex === null || dragIndex === dropIndex) {
      setDragIndex(null);
      return;
    }
    setDraft(prev => {
      if (!prev) return prev;
      const next = [...prev.stops];
      const [item] = next.splice(dragIndex, 1);
      next.splice(dropIndex, 0, item);
      return { ...prev, stops: next };
    });
    setDragIndex(null);
    setDirty(true);
  };

  const handleRemoveStop = (stopId: string) => {
    setDraft(prev => (prev ? { ...prev, stops: prev.stops.filter(s => s.id !== stopId) } : prev));
    if (focusedStopId === stopId) setFocusedStopId(null);
    setDirty(true);
  };

  const handleOptimizeOrder = async () => {
    if (!draft) return;
    const locatedStops = draft.stops.filter(s => typeof s.lat === 'number' && typeof s.lng === 'number');
    const unlocatedStops = draft.stops.filter(s => typeof s.lat !== 'number' || typeof s.lng !== 'number');

    const hasDepCoords =
      typeof draft.departure.lat === 'number' && typeof draft.departure.lng === 'number';
    if (locatedStops.length < (hasDepCoords ? 2 : 3)) {
      onToast('Localize ao menos 2 ou 3 paradas no mapa para otimizar a ordem.');
      return;
    }

    setOptimizing(true);
    const pts = hasDepCoords
      ? [
          { lat: draft.departure.lat as number, lng: draft.departure.lng as number },
          ...locatedStops.map(s => ({ lat: s.lat as number, lng: s.lng as number }))
        ]
      : locatedStops.map(s => ({ lat: s.lat as number, lng: s.lng as number }));

    const result = await optimizeRouteOrder(pts);
    setOptimizing(false);

    if (!result) {
      onToast('Não foi possível otimizar a ordem agora.');
      return;
    }

    const reorderedLocated = hasDepCoords
      ? result.order.filter(i => i > 0).map(i => locatedStops[i - 1])
      : result.order.map(i => locatedStops[i]);

    setPreviousStopsSnapshot(draft.stops);
    setDraft(prev =>
      prev ? { ...prev, stops: [...reorderedLocated, ...unlocatedStops] } : prev
    );
    setSuggestedOrder(null);
    setDirty(true);
    setRecenterSignal(x => x + 1);
    onToast(
      result.isFallback
        ? 'Ordem otimizada por proximidade (mantendo a partida fixa).'
        : 'Ordem otimizada pelas vias reais (OSRM)!'
    );
  };

  // Sort stops by editable Priority (Alta -> Normal -> Baixa) and ascending scheduledTime (HH:mm)
  const handleSortByPriorityAndTime = () => {
    if (!draft || draft.stops.length < 2) {
      onToast('Adicione pelo menos 2 paradas para ordenar por horário/prioridade.');
      return;
    }
    const prioRank: Record<StopPriority, number> = { alta: 0, normal: 1, baixa: 2 };
    setPreviousStopsSnapshot(draft.stops);
    const sorted = [...draft.stops]
      .map((stop, origIdx) => ({ stop, origIdx }))
      .sort((a, b) => {
        const pa = prioRank[a.stop.priority || 'normal'];
        const pb = prioRank[b.stop.priority || 'normal'];
        if (pa !== pb) return pa - pb;
        const ta = (a.stop.scheduledTime || '').trim();
        const tb = (b.stop.scheduledTime || '').trim();
        if (ta && tb) return ta.localeCompare(tb);
        if (ta && !tb) return -1;
        if (!ta && tb) return 1;
        return a.origIdx - b.origIdx;
      })
      .map(x => x.stop);

    setDraft(prev => (prev ? { ...prev, stops: sorted } : prev));
    setSuggestedOrder(null);
    setDirty(true);
    setRecenterSignal(x => x + 1);
    onToast('Paradas ordenadas por prioridade e horário!');
  };

  // Compute an alternate faster route suggestion (preview only — does not mutate current route)
  const handleSuggestFasterRoute = async () => {
    if (!draft) return;
    const locatedStops = draft.stops.filter(s => typeof s.lat === 'number' && typeof s.lng === 'number');
    const unlocatedStops = draft.stops.filter(s => typeof s.lat !== 'number' || typeof s.lng !== 'number');
    const hasDepCoords =
      typeof draft.departure.lat === 'number' && typeof draft.departure.lng === 'number';

    if (locatedStops.length < (hasDepCoords ? 2 : 3)) {
      onToast('Localize ao menos 2 ou 3 paradas no mapa para sugerir uma rota mais rápida.');
      return;
    }

    setSuggesting(true);
    try {
      let proposedLocated: DeliveryRouteStop[] = [];

      if (keepHighPriorityFirst) {
        const highStops = locatedStops
          .filter(s => s.priority === 'alta')
          .sort((a, b) => {
            const ta = a.scheduledTime || '99:99';
            const tb = b.scheduledTime || '99:99';
            return ta.localeCompare(tb);
          });
        const otherStops = locatedStops.filter(s => s.priority !== 'alta');

        const optimizeGroup = async (
          startPt: { lat: number; lng: number } | null,
          group: DeliveryRouteStop[]
        ): Promise<DeliveryRouteStop[]> => {
          if (group.length < 2) return group;
          const pts = startPt
            ? [startPt, ...group.map(s => ({ lat: s.lat as number, lng: s.lng as number }))]
            : group.map(s => ({ lat: s.lat as number, lng: s.lng as number }));
          const opt = await optimizeRouteOrder(pts);
          if (!opt) return group;
          return startPt
            ? opt.order.filter(i => i > 0).map(i => group[i - 1])
            : opt.order.map(i => group[i]);
        };

        const orderedHigh = highStops.length > 0
          ? await optimizeGroup(
              hasDepCoords
                ? { lat: draft.departure.lat as number, lng: draft.departure.lng as number }
                : null,
              highStops
            )
          : [];
        const tailAnchor =
          orderedHigh.length > 0
            ? {
                lat: orderedHigh[orderedHigh.length - 1].lat as number,
                lng: orderedHigh[orderedHigh.length - 1].lng as number
              }
            : hasDepCoords
            ? { lat: draft.departure.lat as number, lng: draft.departure.lng as number }
            : null;
        const orderedOthers = await optimizeGroup(tailAnchor, otherStops);
        proposedLocated = [...orderedHigh, ...orderedOthers];
      } else {
        const pts = hasDepCoords
          ? [
              { lat: draft.departure.lat as number, lng: draft.departure.lng as number },
              ...locatedStops.map(s => ({ lat: s.lat as number, lng: s.lng as number }))
            ]
          : locatedStops.map(s => ({ lat: s.lat as number, lng: s.lng as number }));
        const opt = await optimizeRouteOrder(pts);
        if (!opt) {
          onToast('Não foi possível calcular uma sugestão agora.');
          return;
        }
        proposedLocated = hasDepCoords
          ? opt.order.filter(i => i > 0).map(i => locatedStops[i - 1])
          : opt.order.map(i => locatedStops[i]);
      }

      const fullProposed = [...proposedLocated, ...unlocatedStops];
      const proposedCoords = [
        ...(hasDepCoords
          ? [{ lat: draft.departure.lat as number, lng: draft.departure.lng as number }]
          : []),
        ...proposedLocated.map(s => ({ lat: s.lat as number, lng: s.lng as number }))
      ];

      const proposedPath = await calculateRoutePath(proposedCoords);
      if (!proposedPath) {
        onToast('Não foi possível calcular o trajeto sugerido.');
        return;
      }

      const currentDist = routePath?.distanceMeters ?? draft.totalDistanceMeters ?? 0;
      const currentDur = routePath?.durationSeconds ?? draft.totalDurationSeconds ?? 0;
      const isSameOrder = fullProposed.every((s, idx) => s.id === draft.stops[idx]?.id);

      setSuggestedOrder({
        stops: fullProposed,
        routePath: proposedPath,
        keepHighFirst: keepHighPriorityFirst,
        distanceSavedMeters: currentDist > 0 ? currentDist - proposedPath.distanceMeters : 0,
        durationSavedSeconds: currentDur > 0 ? currentDur - proposedPath.durationSeconds : 0,
        isSameOrder
      });
      setShowSuggestedOnMap(!isSameOrder);
      onToast(
        isSameOrder
          ? 'Sua ordem atual já está otimizada!'
          : 'Sugestão de rota mais rápida pronta abaixo do mapa!'
      );
    } finally {
      setSuggesting(false);
    }
  };

  const handleApplySuggestedRoute = () => {
    if (!draft || !suggestedOrder) return;
    setPreviousStopsSnapshot(draft.stops);
    setDraft(prev => (prev ? { ...prev, stops: suggestedOrder.stops } : prev));
    setSuggestedOrder(null);
    setDirty(true);
    setRecenterSignal(x => x + 1);
    onToast('Ordem sugerida aplicada! Clique em "Salvar alterações" para gravar.');
  };

  const handleUndoReorder = () => {
    if (!draft || !previousStopsSnapshot) return;
    setDraft(prev => (prev ? { ...prev, stops: previousStopsSnapshot } : prev));
    setPreviousStopsSnapshot(null);
    setDirty(true);
    setRecenterSignal(x => x + 1);
    onToast('Ordem anterior restaurada.');
  };

  const handleMarkerDragEnd = useCallback(
    (kind: 'departure' | 'stop', id: string, lat: number, lng: number) => {
      if (kind === 'departure') {
        setDraft(prev => {
          if (!prev) return prev;
          const nextDep = { ...prev.departure, lat, lng };
          saveLastDeparturePoint(nextDep);
          setLastDeparture(nextDep);
          return { ...prev, departure: nextDep };
        });
      } else {
        setDraft(prev => {
          if (!prev) return prev;
          return {
            ...prev,
            stops: prev.stops.map(s =>
              s.id === id ? { ...s, lat, lng, geocodeStatus: 'found', geocodeSource: 'ajuste-manual' } : s
            )
          };
        });
      }
      setDirty(true);
      onToast('Posição ajustada manualmente no mapa.');
    },
    [onToast]
  );

  const handleMapPick = useCallback(
    async (lat: number, lng: number) => {
      const target = pickingTarget;
      if (!target) return;
      setPickingTarget(null);

      // Immediately place the marker at the exact clicked coordinates
      if (target.kind === 'departure') {
        setDraft(prev => {
          if (!prev) return prev;
          const nextDep = { ...prev.departure, lat, lng };
          saveLastDeparturePoint(nextDep);
          setLastDeparture(nextDep);
          return { ...prev, departure: nextDep };
        });
        setDirty(true);
        onToast('Ponto de partida marcado no mapa. Buscando endereço e CEP...');
      } else {
        setDraft(prev => {
          if (!prev) return prev;
          return {
            ...prev,
            stops: prev.stops.map(s =>
              s.id === target.id
                ? { ...s, lat, lng, geocodeStatus: 'found', geocodeSource: 'clique-mapa' }
                : s
            )
          };
        });
        setFocusedStopId(target.id);
        setDirty(true);
        onToast(`Posição de "${target.label}" marcada. Buscando endereço e CEP...`);
      }

      // Reverse geocode to enrich street address & CEP automatically
      const rev = await reverseGeocodeLocation(lat, lng);
      if (!rev.found) {
        onToast('Coordenadas salvas no mapa (endereço/CEP não retornados neste ponto).');
        return;
      }

      if (target.kind === 'departure') {
        setDraft(prev => {
          if (!prev) return prev;
          const nextDep: DeliveryDeparturePoint = {
            ...prev.departure,
            lat,
            lng,
            cep: rev.cep || prev.departure.cep,
            address:
              [rev.address, rev.bairro, [rev.cidade, rev.uf].filter(Boolean).join(' - ')]
                .filter(Boolean)
                .join(', ') || prev.departure.address,
            resolvedAddress: rev.resolvedAddress || prev.departure.resolvedAddress
          };
          saveLastDeparturePoint(nextDep);
          setLastDeparture(nextDep);
          return { ...prev, departure: nextDep };
        });
        onToast(
          rev.cep
            ? `Partida definida! CEP identificado: ${rev.cep}.`
            : 'Partida definida com endereço obtido do mapa.'
        );
      } else {
        setDraft(prev => {
          if (!prev) return prev;
          return {
            ...prev,
            stops: prev.stops.map(s => {
              if (s.id !== target.id) return s;
              return {
                ...s,
                lat,
                lng,
                cep: s.cep || rev.cep || '',
                address: s.address || rev.address || '',
                bairro: s.bairro || rev.bairro || '',
                cidade: s.cidade || rev.cidade || '',
                uf: s.uf || rev.uf || '',
                geocodeStatus: 'found',
                geocodeSource: 'clique-mapa',
                resolvedAddress: rev.resolvedAddress || s.resolvedAddress
              };
            })
          };
        });
        onToast(
          rev.cep
            ? `Localização marcada! CEP detectado: ${rev.cep}.`
            : 'Localização exata do cliente marcada no mapa!'
        );
      }
      setDirty(true);
    },
    [pickingTarget, onToast]
  );

  const handleSave = async () => {
    if (!draft) return;
    setSaving(true);
    await onSaveRoute(draft);
    setSaving(false);
    setDirty(false);
  };

  const handleCreateSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin) return;
    const cleanName = newRouteName.trim() || `Rota ${new Date().toLocaleDateString('pt-BR')}`;
    const dep = readLastDeparturePoint();
    if (pendingRouteFromHistory) {
      const selectedSet = new Set(selectedHistoryStopIds);
      const stopsToAdd = pendingRouteFromHistory.stops.filter(s => selectedSet.has(s.id));
      await onCreateRoute(cleanName, dep, {
        dateKey: pendingRouteFromHistory.dateKey,
        stops: stopsToAdd,
        notes: `Importada da planilha concluída de ${pendingRouteFromHistory.dateLabel}`
      });
    } else {
      await onCreateRoute(cleanName, dep);
    }
    setNewRouteName('');
    closeNewRouteModal();
  };

  const handleDeleteCurrent = async () => {
    if (!isAdmin || !draft) return;
    if (!window.confirm(`Excluir a rota "${draft.name}"?\n\nEsta ação não pode ser desfeita.`)) {
      return;
    }
    await onDeleteRoute(draft.id);
  };

  const locatedCount = draft
    ? draft.stops.filter(s => typeof s.lat === 'number' && typeof s.lng === 'number').length
    : 0;
  const unlocatedCount = draft ? draft.stops.length - locatedCount : 0;
  const mapsUrl = draft ? buildGoogleMapsDirectionsUrl(draft.departure, draft.stops) : '';

  return (
    <div className="w-full max-w-[1440px] mx-auto px-3 sm:px-5 py-4 sm:py-5 print:p-0 print:max-w-none">
      {/* Top Toolbar */}
      <div className="flex flex-wrap items-center justify-between gap-2.5 mb-4 print:hidden">
        <div className="flex items-center gap-2.5 min-w-0">
          <button
            type="button"
            onClick={onBack}
            className="h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer shrink-0"
          >
            <ArrowLeft className="w-4 h-4" />
            Voltar
          </button>
          <div className="flex items-center gap-2 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0">
              <RouteIcon className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h1 className="text-sm sm:text-base font-black text-slate-900 dark:text-slate-100 leading-tight truncate">
                Rotas de Entrega
              </h1>
              <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate">
                OpenStreetMap + Leaflet · {isAdmin ? 'ADM (criar, editar e excluir)' : 'Edição liberada (criação restrita ao ADM)'}
              </p>
            </div>
          </div>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          {routes.length > 0 && (
            <select
              value={draft?.id || ''}
              onChange={e => {
                if (dirty && !window.confirm('Existem alterações não salvas nesta rota. Deseja trocar mesmo assim?')) {
                  return;
                }
                onSelectRoute(e.target.value);
              }}
              aria-label="Selecionar rota"
              className="h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-800 dark:text-slate-100 max-w-[230px] outline-none focus:border-blue-500"
            >
              {routes.map(r => (
                <option key={r.id} value={r.id}>
                  {r.name} ({r.stops.length})
                </option>
              ))}
            </select>
          )}

          {isAdmin && (
            <button
              type="button"
              onClick={() => {
                onClearPendingRouteFromHistory?.();
                setSelectedHistoryStopIds([]);
                setNewRouteName(`Rota ${new Date().toLocaleDateString('pt-BR')}`);
                setShowNewRouteModal(true);
              }}
              className="h-9 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-black inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Nova rota
            </button>
          )}

          {draft && (
            <>
              <button
                type="button"
                onClick={handleSave}
                disabled={saving}
                className={`h-9 px-3 rounded-lg border text-xs font-black inline-flex items-center gap-1.5 cursor-pointer transition ${
                  dirty
                    ? 'bg-emerald-600 hover:bg-emerald-700 border-emerald-600 text-white'
                    : 'bg-white dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700'
                }`}
              >
                {saving ? <Loader2 className="w-3.5 h-3.5 animate-spin" /> : <Save className="w-3.5 h-3.5" />}
                {dirty ? 'Salvar alterações' : 'Salvo'}
              </button>

              <button
                type="button"
                onClick={() => setShowRomaneio(true)}
                className="h-9 px-3 rounded-lg bg-slate-900 dark:bg-slate-100 hover:bg-slate-800 dark:hover:bg-white text-white dark:text-slate-900 text-xs font-black inline-flex items-center gap-1.5 cursor-pointer"
              >
                <Printer className="w-3.5 h-3.5" />
                Romaneio
              </button>

              {isAdmin && (
                <button
                  type="button"
                  onClick={handleDeleteCurrent}
                  title="Excluir rota atual (ADM)"
                  aria-label="Excluir rota"
                  className="h-9 w-9 rounded-lg border border-red-200 dark:border-red-900/60 bg-white dark:bg-slate-800 text-red-600 dark:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 inline-flex items-center justify-center cursor-pointer"
                >
                  <Trash2 className="w-4 h-4" />
                </button>
              )}
            </>
          )}
        </div>
      </div>

      {/* Empty state if no route exists yet */}
      {!draft ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-8 text-center max-w-xl mx-auto mt-8">
          <div className="w-12 h-12 rounded-xl bg-blue-50 dark:bg-blue-950/50 text-blue-600 dark:text-blue-400 flex items-center justify-center mx-auto mb-3">
            <RouteIcon className="w-6 h-6" />
          </div>
          <h2 className="text-base font-black text-slate-900 dark:text-slate-100">
            Nenhuma rota de entrega cadastrada ainda
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400 mt-1.5 leading-relaxed">
            {isAdmin
              ? 'Crie a primeira rota para começar a adicionar clientes pela pesquisa, visualizar no mapa e imprimir o romaneio.'
              : 'Aguarde um administrador criar uma rota. Assim que criada, todos os usuários podem adicionar clientes, ajustar paradas e imprimir o romaneio.'}
          </p>
          {isAdmin && (
            <button
              type="button"
              onClick={() => {
                onClearPendingRouteFromHistory?.();
                setSelectedHistoryStopIds([]);
                setNewRouteName(`Rota ${new Date().toLocaleDateString('pt-BR')}`);
                setShowNewRouteModal(true);
              }}
              className="mt-4 h-10 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-black inline-flex items-center gap-1.5 cursor-pointer"
            >
              <Plus className="w-4 h-4" />
              Criar primeira rota
            </button>
          )}
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-4 items-start print:hidden">
          {/* LEFT PANEL: Departure, Driver Info, Search & Ordered Stops */}
          <div className="lg:col-span-5 xl:col-span-4 flex flex-col gap-3">
            {/* Route Metadata Card */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 space-y-2.5">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                <label className="sm:col-span-2 flex flex-col gap-1">
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">
                    Nome da Rota
                  </span>
                  <input
                    type="text"
                    value={draft.name}
                    onChange={e => {
                      setDraft(prev => (prev ? { ...prev, name: e.target.value } : prev));
                      setDirty(true);
                    }}
                    placeholder="Ex.: Rota Centro — Manhã"
                    className="h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-bold text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500 focus:bg-white dark:focus:bg-slate-900"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1">
                    <User className="w-3 h-3" /> Motorista
                  </span>
                  <input
                    type="text"
                    value={draft.driverName}
                    onChange={e => {
                      setDraft(prev => (prev ? { ...prev, driverName: e.target.value } : prev));
                      setDirty(true);
                    }}
                    placeholder="Nome do motorista"
                    className="h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500"
                  />
                </label>

                <label className="flex flex-col gap-1">
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1">
                    <Truck className="w-3 h-3" /> Placa do Carro
                  </span>
                  <input
                    type="text"
                    maxLength={10}
                    value={draft.vehiclePlate}
                    onChange={e => {
                      setDraft(prev =>
                        prev ? { ...prev, vehiclePlate: e.target.value.toUpperCase() } : prev
                      );
                      setDirty(true);
                    }}
                    placeholder="ABC-1D23"
                    className="h-9 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono font-bold uppercase text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500"
                  />
                </label>
              </div>
            </div>

            {/* Departure Point Card (Editable + Last Used Memory) */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
              <button
                type="button"
                onClick={() => setDepartureOpen(o => !o)}
                className="w-full px-3 py-2.5 flex items-center justify-between gap-2 bg-emerald-50/70 dark:bg-emerald-950/30 border-b border-emerald-100 dark:border-emerald-900/50 cursor-pointer text-left"
              >
                <div className="flex items-center gap-2 min-w-0">
                  <span className="w-5 h-5 rounded-full bg-emerald-600 text-white text-[10px] font-black flex items-center justify-center shrink-0">
                    P
                  </span>
                  <div className="min-w-0">
                    <div className="text-[11px] font-black text-emerald-900 dark:text-emerald-200 truncate">
                      Ponto de Partida (Saída)
                    </div>
                    <div className="text-[10px] text-emerald-700 dark:text-emerald-400 truncate">
                      {draft.departure.address || draft.departure.cep || 'Defina o endereço de saída'}
                    </div>
                  </div>
                </div>
                <span className="text-[10px] font-bold text-emerald-700 dark:text-emerald-300 shrink-0">
                  {departureOpen ? 'Ocultar' : 'Editar'}
                </span>
              </button>

              {departureOpen && (
                <div className="p-3 space-y-2">
                  <div className="grid grid-cols-12 gap-2">
                    <input
                      type="text"
                      value={draft.departure.label}
                      onChange={e => {
                        setDraft(prev =>
                          prev
                            ? { ...prev, departure: { ...prev.departure, label: e.target.value } }
                            : prev
                        );
                        setDirty(true);
                      }}
                      placeholder="Nome (ex.: Depósito)"
                      className="col-span-7 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold text-slate-900 dark:text-slate-100 outline-none focus:border-emerald-500"
                    />
                    <input
                      type="text"
                      inputMode="numeric"
                      maxLength={9}
                      value={draft.departure.cep}
                      onChange={e => {
                        const formatted = formatCep(e.target.value);
                        setDraft(prev =>
                          prev
                            ? {
                                ...prev,
                                departure: { ...prev.departure, cep: formatted }
                              }
                            : prev
                        );
                        setDirty(true);
                      }}
                      placeholder="CEP"
                      className="col-span-5 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-mono text-slate-900 dark:text-slate-100 outline-none focus:border-emerald-500"
                    />
                  </div>
                  <div className="flex gap-2">
                    <input
                      type="text"
                      value={draft.departure.address}
                      onChange={e => {
                        setDraft(prev =>
                          prev
                            ? {
                                ...prev,
                                departure: { ...prev.departure, address: e.target.value }
                              }
                            : prev
                        );
                        setDirty(true);
                      }}
                      placeholder="Endereço completo de saída (Rua, Nº, Cidade - UF)"
                      className="flex-1 min-w-0 h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100 outline-none focus:border-emerald-500"
                    />
                    <button
                      type="button"
                      onClick={() => handleGeocodeDeparture()}
                      disabled={geocodingDep}
                      title="Buscar coordenadas pelo endereço ou CEP digitado"
                      className="h-8 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 text-white text-[11px] font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer"
                    >
                      {geocodingDep ? (
                        <Loader2 className="w-3.5 h-3.5 animate-spin" />
                      ) : (
                        <MapPin className="w-3.5 h-3.5" />
                      )}
                      Fixar
                    </button>
                    <button
                      type="button"
                      onClick={() => {
                        if (pickingTarget?.kind === 'departure') {
                          setPickingTarget(null);
                        } else {
                          setPickingTarget({
                            kind: 'departure',
                            id: 'departure',
                            label: draft.departure.label || 'Ponto de Partida'
                          });
                        }
                      }}
                      title="Escolher ponto de partida clicando direto no mapa"
                      className={`h-8 px-2.5 rounded-lg border text-[11px] font-bold inline-flex items-center gap-1 shrink-0 cursor-pointer transition ${
                        pickingTarget?.kind === 'departure'
                          ? 'bg-slate-900 text-white border-slate-900 dark:bg-emerald-500 dark:border-emerald-500'
                          : 'bg-white dark:bg-slate-800 text-emerald-700 dark:text-emerald-300 border-emerald-200 dark:border-emerald-800 hover:bg-emerald-50 dark:hover:bg-emerald-950/50'
                      }`}
                    >
                      <Crosshair className="w-3.5 h-3.5" />
                      {pickingTarget?.kind === 'departure' ? 'Cancelar' : 'No mapa'}
                    </button>
                  </div>

                  {(lastDeparture.address || lastDeparture.cep) && (
                    <div className="flex items-center justify-between gap-2 pt-1 text-[10px] text-slate-500 dark:text-slate-400">
                      <span className="truncate flex items-center gap-1">
                        <History className="w-3 h-3 shrink-0" />
                        Última saída: {lastDeparture.label} ({lastDeparture.cep || lastDeparture.address})
                      </span>
                      <button
                        type="button"
                        onClick={handleApplyLastDeparture}
                        className="text-emerald-700 dark:text-emerald-400 font-bold hover:underline shrink-0 cursor-pointer"
                      >
                        Usar
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>

            {/* Quick Client Search */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3">
              <div className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-1.5">
                Adicionar cliente à rota
              </div>
              <div className="relative">
                <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2" />
                <input
                  type="text"
                  value={quickQuery}
                  onChange={e => setQuickQuery(e.target.value)}
                  placeholder="Buscar por código, nome, CNPJ ou CEP..."
                  className="w-full h-9 pl-8 pr-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500 focus:bg-white dark:focus:bg-slate-900"
                />
                {quickQuery && (
                  <button
                    type="button"
                    onClick={() => setQuickQuery('')}
                    aria-label="Limpar busca"
                    className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {deferredQuickQuery.trim() && quickSearchResult.total === 0 && (
                <div className="mt-2 px-2.5 py-2 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 text-[11px] text-slate-500 dark:text-slate-400">
                  Nenhum cliente encontrado para "{deferredQuickQuery.trim()}".
                </div>
              )}

              {quickSearchResult.items.length > 0 && (
                <div className="mt-2">
                  <div className="text-[10px] font-bold text-slate-500 dark:text-slate-400 mb-1 px-0.5">
                    {quickSearchResult.total > quickSearchResult.items.length
                      ? `Exibindo ${quickSearchResult.items.length} de ${quickSearchResult.total} cliente(s) — digite mais detalhes para refinar`
                      : `${quickSearchResult.total} cliente(s) encontrado(s)`}
                  </div>
                  <div className="border border-slate-200 dark:border-slate-700 rounded-lg divide-y divide-slate-100 dark:divide-slate-800 max-h-64 overflow-y-auto">
                    {quickSearchResult.items.map((item, idx) => {
                      const cepFormatted = formatCep(item.cep);
                      const alreadyIn = draft.stops.some(
                        s =>
                          (item.row._docId && s.clientDocId === item.row._docId) ||
                          (item.code && s.code === item.code)
                      );
                      return (
                        <button
                          key={item.row._docId || idx}
                          type="button"
                          onClick={() => handleAddClientStop(item.row)}
                          className="w-full px-2.5 py-2 flex items-center justify-between gap-2 text-left hover:bg-blue-50 dark:hover:bg-slate-800 transition cursor-pointer"
                        >
                          <div className="min-w-0">
                            <div className="text-xs font-bold text-slate-900 dark:text-slate-100 truncate">
                              {item.code ? `[${item.code}] ` : ''}{item.name}
                            </div>
                            <div className="text-[10px] text-slate-500 dark:text-slate-400 truncate">
                              {[item.fantasia && item.fantasia !== item.name ? item.fantasia : '', item.bairro, item.cidade, cepFormatted ? `CEP ${cepFormatted}` : 'Sem CEP']
                                .filter(Boolean)
                                .join(' · ')}
                            </div>
                          </div>
                          <span
                            className={`text-[10px] font-black px-2 py-1 rounded shrink-0 ${
                              alreadyIn
                                ? 'bg-emerald-50 dark:bg-emerald-950/60 text-emerald-700 dark:text-emerald-300'
                                : 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                            }`}
                          >
                            {alreadyIn ? 'Na rota' : '+ Add'}
                          </span>
                        </button>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>

            {/* Ordered Stops List */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden flex flex-col">
              <div className="px-3 py-2.5 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 bg-slate-50/70 dark:bg-slate-800/50">
                <div className="text-xs font-black text-slate-800 dark:text-slate-100">
                  Paradas ({draft.stops.length})
                  {unlocatedCount > 0 && (
                    <span className="ml-1.5 text-[10px] font-bold text-amber-600 dark:text-amber-400">
                      · {unlocatedCount} pendente(s)
                    </span>
                  )}
                </div>
                <div className="flex flex-wrap items-center gap-1.5">
                  {unlocatedCount > 0 && (
                    <button
                      type="button"
                      onClick={handleGeocodeAllPending}
                      disabled={geocodingAll}
                      className="h-7 px-2 rounded-md border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      {geocodingAll ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <RefreshCw className="w-3 h-3" />
                      )}
                      Localizar
                    </button>
                  )}
                  <button
                    type="button"
                    onClick={handleSortByPriorityAndTime}
                    disabled={draft.stops.length < 2}
                    title="Ordenar paradas por prioridade (Alta → Normal → Baixa) e horário"
                    className="h-7 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 disabled:opacity-50 text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                  >
                    <ArrowUpDown className="w-3 h-3" />
                    Horário/Prio.
                  </button>
                  <button
                    type="button"
                    onClick={handleOptimizeOrder}
                    disabled={optimizing || locatedCount < 2}
                    title="Reordenar automaticamente para menor distância"
                    className="h-7 px-2 rounded-md border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 hover:bg-blue-100 dark:hover:bg-blue-900/60 disabled:opacity-50 text-[10px] font-bold inline-flex items-center gap-1 cursor-pointer"
                  >
                    {optimizing ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <Sparkles className="w-3 h-3" />
                    )}
                    Otimizar
                  </button>
                </div>
              </div>

              {draft.stops.length === 0 ? (
                <div className="p-6 text-center text-xs text-slate-500 dark:text-slate-400">
                  Use a busca acima ou o botão de rota nos cards de clientes na pesquisa principal para adicionar paradas.
                </div>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800 max-h-[420px] overflow-y-auto">
                  {draft.stops.map((stop, idx) => {
                    const isLocated = typeof stop.lat === 'number' && typeof stop.lng === 'number';
                    const isLoading = stop.geocodeStatus === 'loading';
                    const isFocused = focusedStopId === stop.id;
                    return (
                      <div
                        key={stop.id}
                        draggable
                        onDragStart={() => setDragIndex(idx)}
                        onDragOver={e => e.preventDefault()}
                        onDrop={() => handleDropStop(idx)}
                        className={`p-2.5 transition ${
                          isFocused
                            ? 'bg-blue-50/70 dark:bg-blue-950/30'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/40'
                        }`}
                      >
                        <div className="flex items-start gap-2">
                          <button
                            type="button"
                            onClick={() => setFocusedStopId(stop.id)}
                            title="Focar no mapa"
                            className={`w-6 h-6 rounded-full text-[11px] font-black flex items-center justify-center shrink-0 mt-0.5 cursor-pointer ${
                              stop.priority === 'alta'
                                ? 'bg-red-600 text-white ring-2 ring-red-200 dark:ring-red-900/70'
                                : isLocated
                                ? 'bg-blue-600 text-white'
                                : 'bg-slate-200 dark:bg-slate-700 text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            {idx + 1}
                          </button>

                          <div className="flex-1 min-w-0">
                            <div
                              onClick={() => setFocusedStopId(stop.id)}
                              className="text-xs font-extrabold text-slate-900 dark:text-slate-100 leading-tight cursor-pointer truncate"
                            >
                              {stop.code ? `${stop.code} · ` : ''}
                              {stop.name}
                            </div>
                            <div className="text-[10.5px] text-slate-600 dark:text-slate-400 mt-0.5 leading-snug">
                              {[stop.address, stop.bairro, [stop.cidade, stop.uf].filter(Boolean).join('/')]
                                .filter(Boolean)
                                .join(' · ') || 'Endereço não informado'}
                            </div>
                            <div className="flex flex-wrap items-center gap-x-2 gap-y-1 mt-1">
                              <span className="text-[10px] font-mono text-slate-500 dark:text-slate-400">
                                CEP: {stop.cep || 'Não informado'}
                              </span>

                              {isLoading && (
                                <span className="text-[10px] font-bold text-blue-600 dark:text-blue-400 inline-flex items-center gap-0.5">
                                  <Loader2 className="w-2.5 h-2.5 animate-spin" /> Buscando mapa...
                                </span>
                              )}
                              {!isLoading && isLocated && (
                                <span
                                  className={`text-[10px] font-bold inline-flex items-center gap-0.5 ${
                                    stop.geocodeSource === 'cep-especial-bairro-cidade'
                                      ? 'text-amber-600 dark:text-amber-400'
                                      : 'text-emerald-600 dark:text-emerald-400'
                                  }`}
                                  title={
                                    stop.geocodeSource === 'cep-especial-bairro-cidade'
                                      ? 'CEP especial (final 900–999 ou 000): aproximado pelo bairro e cidade. Use "No mapa" para ajustar o ponto exato.'
                                      : stop.resolvedAddress || undefined
                                  }
                                >
                                  <CheckCircle2 className="w-2.5 h-2.5" />
                                  {stop.geocodeSource === 'cep-especial-bairro-cidade'
                                    ? 'No mapa (bairro)'
                                    : 'No mapa'}
                                </span>
                              )}
                              {!isLoading && !isLocated && (
                                <span className="text-[10px] font-bold text-amber-600 dark:text-amber-400 inline-flex items-center gap-0.5">
                                  <AlertCircle className="w-2.5 h-2.5" /> Não localizado
                                </span>
                              )}

                              <button
                                type="button"
                                onClick={() => geocodeSingleStop(stop)}
                                className="text-[10px] font-bold text-blue-600 dark:text-blue-400 hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                              >
                                <RefreshCw className="w-2.5 h-2.5" /> Relocalizar
                              </button>

                              <button
                                type="button"
                                onClick={() => {
                                  if (pickingTarget?.kind === 'stop' && pickingTarget.id === stop.id) {
                                    setPickingTarget(null);
                                  } else {
                                    setPickingTarget({
                                      kind: 'stop',
                                      id: stop.id,
                                      label: stop.name
                                    });
                                    onToast(`Clique no mapa para definir o ponto exato de "${stop.name}".`);
                                  }
                                }}
                                className={`text-[10px] font-bold hover:underline inline-flex items-center gap-0.5 cursor-pointer ${
                                  pickingTarget?.kind === 'stop' && pickingTarget.id === stop.id
                                    ? 'text-slate-900 dark:text-white bg-amber-200/80 dark:bg-amber-600/40 px-1.5 rounded'
                                    : 'text-emerald-700 dark:text-emerald-400'
                                }`}
                              >
                                <Crosshair className="w-2.5 h-2.5" />
                                {pickingTarget?.kind === 'stop' && pickingTarget.id === stop.id
                                  ? 'Clicando...'
                                  : 'No mapa'}
                              </button>

                              <button
                                type="button"
                                onClick={() => handleSyncStopFromClient(stop)}
                                className="text-[10px] font-bold text-slate-600 dark:text-slate-300 hover:text-blue-600 hover:underline inline-flex items-center gap-0.5 cursor-pointer"
                              >
                                <Edit3 className="w-2.5 h-2.5" /> Editar CEP
                              </button>
                            </div>

                            {/* Editable Time Window & Priority */}
                            <div className="mt-1.5 flex items-center gap-1.5">
                              <label className="inline-flex items-center gap-1 h-7 px-1.5 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 text-[10px] text-slate-600 dark:text-slate-300">
                                <Clock className="w-3 h-3 shrink-0 text-slate-400" />
                                <input
                                  type="time"
                                  aria-label={`Horário da parada ${idx + 1}`}
                                  value={stop.scheduledTime || ''}
                                  onChange={e => {
                                    const val = e.target.value;
                                    setDraft(prev =>
                                      prev
                                        ? {
                                            ...prev,
                                            stops: prev.stops.map(s =>
                                              s.id === stop.id ? { ...s, scheduledTime: val } : s
                                            )
                                          }
                                        : prev
                                    );
                                    setDirty(true);
                                  }}
                                  className="bg-transparent text-[10.5px] font-mono font-bold text-slate-800 dark:text-slate-100 outline-none w-[74px]"
                                />
                              </label>

                              <select
                                aria-label={`Prioridade da parada ${idx + 1}`}
                                value={stop.priority || 'normal'}
                                onChange={e => {
                                  const val = e.target.value as StopPriority;
                                  setDraft(prev =>
                                    prev
                                      ? {
                                          ...prev,
                                          stops: prev.stops.map(s =>
                                            s.id === stop.id ? { ...s, priority: val } : s
                                          )
                                        }
                                      : prev
                                  );
                                  setDirty(true);
                                }}
                                className={`h-7 px-1.5 rounded border text-[10px] font-black outline-none cursor-pointer ${
                                  stop.priority === 'alta'
                                    ? 'border-red-300 dark:border-red-800 bg-red-50 dark:bg-red-950/50 text-red-700 dark:text-red-300'
                                    : stop.priority === 'baixa'
                                    ? 'border-slate-200 dark:border-slate-700 bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                                    : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200'
                                }`}
                              >
                                <option value="alta">Alta</option>
                                <option value="normal">Normal</option>
                                <option value="baixa">Baixa</option>
                              </select>
                            </div>

                            <input
                              type="text"
                              value={stop.obs || ''}
                              onChange={e => {
                                const val = e.target.value;
                                setDraft(prev =>
                                  prev
                                    ? {
                                        ...prev,
                                        stops: prev.stops.map(s =>
                                          s.id === stop.id ? { ...s, obs: val } : s
                                        )
                                      }
                                    : prev
                                );
                                setDirty(true);
                              }}
                              placeholder="Obs. entrega / NF / horário (sai no romaneio)"
                              className="mt-1.5 w-full h-7 px-2 rounded border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 text-[10.5px] text-slate-700 dark:text-slate-200 outline-none focus:border-blue-500"
                            />
                          </div>

                          <div className="flex flex-col items-center gap-0.5 shrink-0">
                            <button
                              type="button"
                              onClick={() => handleMoveStop(idx, -1)}
                              disabled={idx === 0}
                              title="Subir parada"
                              className="w-6 h-5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-500 hover:text-blue-600 disabled:opacity-30 flex items-center justify-center cursor-pointer"
                            >
                              <ChevronUp className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleMoveStop(idx, 1)}
                              disabled={idx === draft.stops.length - 1}
                              title="Descer parada"
                              className="w-6 h-5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-500 hover:text-blue-600 disabled:opacity-30 flex items-center justify-center cursor-pointer"
                            >
                              <ChevronDown className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => handleRemoveStop(stop.id)}
                              title="Remover parada"
                              className="w-6 h-5 rounded border border-red-100 dark:border-red-900/50 bg-white dark:bg-slate-800 text-red-500 hover:bg-red-50 flex items-center justify-center cursor-pointer mt-0.5"
                            >
                              <Trash2 className="w-3 h-3" />
                            </button>
                          </div>
                        </div>
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>

          {/* RIGHT PANEL: Summary Strip + Interactive Leaflet Map */}
          <div className="lg:col-span-7 xl:col-span-8 flex flex-col gap-3">
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-3.5 py-2.5 flex flex-wrap items-center justify-between gap-2.5">
              <div className="flex flex-wrap items-center gap-4 text-xs">
                <div>
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">
                    Paradas no mapa
                  </span>
                  <span className="font-black text-slate-900 dark:text-slate-100 tabular-nums">
                    {locatedCount} / {draft.stops.length}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">
                    Distância total
                  </span>
                  <span className="font-black text-slate-900 dark:text-slate-100 tabular-nums">
                    {calculatingPath
                      ? 'Calculando...'
                      : formatDistanceKm(routePath?.distanceMeters ?? draft.totalDistanceMeters)}
                  </span>
                </div>
                <div>
                  <span className="text-[10px] font-black uppercase tracking-wider text-slate-400 block">
                    Tempo estimado
                  </span>
                  <span className="font-black text-slate-900 dark:text-slate-100 tabular-nums">
                    {calculatingPath
                      ? '...'
                      : formatDurationPt(routePath?.durationSeconds ?? draft.totalDurationSeconds)}
                  </span>
                </div>
                {routePath?.isFallback && (
                  <span className="text-[10px] font-bold text-amber-600 dark:text-amber-400">
                    Linha direta estimada
                  </span>
                )}
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={() => setRecenterSignal(x => x + 1)}
                  className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                >
                  <Crosshair className="w-3.5 h-3.5" />
                  Centralizar
                </button>
                {locatedCount > 0 && (
                  <a
                    href={mapsUrl}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="h-8 px-2.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 hover:bg-blue-100 text-[11px] font-bold inline-flex items-center gap-1"
                  >
                    <ExternalLink className="w-3.5 h-3.5" />
                    Abrir rota no Maps
                  </a>
                )}
              </div>
            </div>

            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-1.5 h-[440px] lg:h-[calc(100vh-260px)] min-h-[400px]">
              <RouteMap
                departure={draft.departure}
                stops={draft.stops}
                routePath={routePath}
                suggestedPath={suggestedOrder && showSuggestedOnMap ? suggestedOrder.routePath : null}
                focusedStopId={focusedStopId}
                pickingTarget={pickingTarget}
                onMapPick={handleMapPick}
                onCancelPick={() => setPickingTarget(null)}
                onStopSelect={setFocusedStopId}
                onMarkerDragEnd={handleMarkerDragEnd}
                recenterSignal={recenterSignal}
              />
            </div>

            {/* Suggested Alternate Faster Route Card (below map) */}
            <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-3 space-y-2.5">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <div className="text-xs font-black text-slate-900 dark:text-slate-100 flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-emerald-600 dark:text-emerald-400 shrink-0" />
                    Sugestão de rota alternada mais rápida
                  </div>
                  <div className="text-[10.5px] text-slate-500 dark:text-slate-400">
                    Analisa a localização de cada cliente para sugerir o menor tempo e distância sem alterar sua rota atual.
                  </div>
                </div>

                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 text-[10.5px] font-semibold text-slate-600 dark:text-slate-300 cursor-pointer select-none">
                    <input
                      type="checkbox"
                      checked={keepHighPriorityFirst}
                      onChange={e => setKeepHighPriorityFirst(e.target.checked)}
                      className="rounded border-slate-300 dark:border-slate-600 dark:bg-slate-800 text-emerald-600 focus:ring-emerald-500"
                    />
                    Manter prioridade Alta primeiro
                  </label>

                  {previousStopsSnapshot && (
                    <button
                      type="button"
                      onClick={handleUndoReorder}
                      className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                    >
                      <Undo2 className="w-3.5 h-3.5" />
                      Desfazer
                    </button>
                  )}

                  <button
                    type="button"
                    onClick={handleSuggestFasterRoute}
                    disabled={suggesting || locatedCount < 2}
                    className="h-8 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-[11px] font-black inline-flex items-center gap-1.5 cursor-pointer"
                  >
                    {suggesting ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Sparkles className="w-3.5 h-3.5" />
                    )}
                    {suggestedOrder ? 'Recalcular sugestão' : 'Sugerir rota mais rápida'}
                  </button>
                </div>
              </div>

              {suggestedOrder && (
                <div className="pt-2.5 border-t border-slate-100 dark:border-slate-800 space-y-2.5">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div className="flex flex-wrap items-center gap-3 text-[11px]">
                      <span className="text-slate-600 dark:text-slate-300">
                        Atual:{' '}
                        <strong className="font-black tabular-nums">
                          {formatDistanceKm(routePath?.distanceMeters ?? draft.totalDistanceMeters)}
                        </strong>{' '}
                        ·{' '}
                        <strong className="font-black tabular-nums">
                          {formatDurationPt(routePath?.durationSeconds ?? draft.totalDurationSeconds)}
                        </strong>
                      </span>
                      <span className="text-emerald-700 dark:text-emerald-300">
                        Sugerida:{' '}
                        <strong className="font-black tabular-nums">
                          {formatDistanceKm(suggestedOrder.routePath.distanceMeters)}
                        </strong>{' '}
                        ·{' '}
                        <strong className="font-black tabular-nums">
                          {formatDurationPt(suggestedOrder.routePath.durationSeconds)}
                        </strong>
                      </span>
                      {suggestedOrder.isSameOrder ? (
                        <span className="px-2 py-0.5 rounded bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-bold text-[10px]">
                          Ordem atual já é a mais rápida
                        </span>
                      ) : suggestedOrder.distanceSavedMeters > 50 || suggestedOrder.durationSavedSeconds > 30 ? (
                        <span className="px-2 py-0.5 rounded bg-emerald-100 dark:bg-emerald-950/70 text-emerald-800 dark:text-emerald-300 font-black text-[10px]">
                          Economia:{' '}
                          {suggestedOrder.distanceSavedMeters > 50
                            ? `-${formatDistanceKm(suggestedOrder.distanceSavedMeters)}`
                            : ''}
                          {suggestedOrder.distanceSavedMeters > 50 && suggestedOrder.durationSavedSeconds > 30
                            ? ' · '
                            : ''}
                          {suggestedOrder.durationSavedSeconds > 30
                            ? `-${formatDurationPt(suggestedOrder.durationSavedSeconds)}`
                            : ''}
                        </span>
                      ) : null}
                    </div>

                    {!suggestedOrder.isSameOrder && (
                      <div className="flex items-center gap-2">
                        <button
                          type="button"
                          onClick={() => setShowSuggestedOnMap(v => !v)}
                          className="h-7 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 text-[10.5px] font-bold inline-flex items-center gap-1 cursor-pointer"
                        >
                          {showSuggestedOnMap ? <EyeOff className="w-3 h-3" /> : <Eye className="w-3 h-3" />}
                          {showSuggestedOnMap ? 'Ocultar no mapa' : 'Ver no mapa'}
                        </button>
                        <button
                          type="button"
                          onClick={handleApplySuggestedRoute}
                          className="h-7 px-3 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[10.5px] font-black cursor-pointer"
                        >
                          Aplicar ordem sugerida
                        </button>
                      </div>
                    )}
                  </div>

                  {/* Preview chip sequence */}
                  <div className="flex flex-wrap items-center gap-1.5 text-[10px]">
                    <span className="px-1.5 py-0.5 rounded bg-emerald-600 text-white font-black">P</span>
                    {suggestedOrder.stops.map((s, idx) => (
                      <React.Fragment key={s.id}>
                        <span className="text-slate-400">→</span>
                        <span
                          className={`px-2 py-0.5 rounded border font-semibold max-w-[190px] truncate ${
                            s.priority === 'alta'
                              ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-800 text-red-800 dark:text-red-300'
                              : 'bg-slate-50 dark:bg-slate-800 border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-200'
                          }`}
                          title={`${idx + 1}. ${s.name}${s.scheduledTime ? ` (${s.scheduledTime})` : ''}`}
                        >
                          <strong className="font-black mr-1">{idx + 1}.</strong>
                          {s.code ? `${s.code} · ` : ''}
                          {s.name}
                          {s.scheduledTime ? ` (${s.scheduledTime})` : ''}
                        </span>
                      </React.Fragment>
                    ))}
                  </div>
                </div>
              )}
            </div>

            <div className="text-[10.5px] text-slate-500 dark:text-slate-400 flex flex-wrap items-center justify-between gap-2 px-1">
              <span>Dica: clientes muito próximos são separados automaticamente no mapa com linha guia para manter todos os números visíveis.</span>
              <span>Última edição por {draft.updatedBy || userEmail}</span>
            </div>
          </div>
        </div>
      )}

      {/* New Route Modal (ADM only) */}
      {showNewRouteModal && isAdmin && (
        <div
          className="fixed inset-0 z-50 bg-slate-900/50 backdrop-blur-xs flex items-center justify-center p-4 print:hidden"
          onMouseDown={e => {
            if (e.target === e.currentTarget) closeNewRouteModal();
          }}
        >
          <form
            onSubmit={handleCreateSubmit}
            className={`w-full ${
              pendingRouteFromHistory ? 'max-w-lg' : 'max-w-md'
            } bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden flex flex-col max-h-[90vh]`}
          >
            <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between shrink-0">
              <div className="min-w-0">
                <h3 className="text-sm font-black text-slate-900 dark:text-slate-100">
                  Nova Rota de Entrega
                </h3>
                {pendingRouteFromHistory && (
                  <p className="text-[11px] text-emerald-700 dark:text-emerald-400 font-semibold mt-0.5">
                    Planilha concluída de {pendingRouteFromHistory.dateLabel}
                  </p>
                )}
              </div>
              <button
                type="button"
                onClick={closeNewRouteModal}
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer shrink-0"
                aria-label="Fechar"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="p-4 space-y-3 overflow-y-auto">
              <label className="flex flex-col gap-1">
                <span className="text-[11px] font-black text-slate-600 dark:text-slate-300">
                  Nome da Rota
                </span>
                <input
                  type="text"
                  autoFocus
                  required
                  value={newRouteName}
                  onChange={e => setNewRouteName(e.target.value)}
                  placeholder="Ex.: Rota Zona Sul — Manhã"
                  className="h-10 px-3 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-sm text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500"
                />
              </label>
              <div className="text-[11px] text-slate-500 dark:text-slate-400 bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700 rounded-lg p-2.5">
                <strong>Partida inicial:</strong>{' '}
                {lastDeparture.address || lastDeparture.cep
                  ? `${lastDeparture.label} (${lastDeparture.address || lastDeparture.cep}) — última usada`
                  : 'Será configurável dentro da rota.'}
              </div>

              {pendingRouteFromHistory && (
                <div className="rounded-xl border border-emerald-200 dark:border-emerald-800/80 bg-emerald-50/50 dark:bg-emerald-950/20 overflow-hidden">
                  <div className="px-3 py-2 border-b border-emerald-200/80 dark:border-emerald-800/60 flex flex-wrap items-center justify-between gap-2">
                    <div className="text-[11px] font-extrabold text-emerald-900 dark:text-emerald-200">
                      Clientes adicionados automaticamente ({selectedHistoryStopIds.length}/
                      {pendingRouteFromHistory.stops.length})
                    </div>
                    <button
                      type="button"
                      onClick={() => {
                        if (
                          selectedHistoryStopIds.length === pendingRouteFromHistory.stops.length
                        ) {
                          setSelectedHistoryStopIds([]);
                        } else {
                          setSelectedHistoryStopIds(pendingRouteFromHistory.stops.map(s => s.id));
                        }
                      }}
                      className="text-[10.5px] font-bold text-blue-700 dark:text-blue-400 hover:underline cursor-pointer"
                    >
                      {selectedHistoryStopIds.length === pendingRouteFromHistory.stops.length
                        ? 'Desmarcar todos'
                        : 'Marcar todos'}
                    </button>
                  </div>
                  <div className="px-3 py-1.5 border-b border-emerald-200/60 dark:border-emerald-800/50 flex flex-wrap items-center gap-x-3 gap-y-1 text-[10.5px] text-slate-600 dark:text-slate-300">
                    <span>
                      <strong>{pendingRouteFromHistory.matchedCount}</strong> encontrado(s) no cadastro
                    </span>
                    {pendingRouteFromHistory.unmatchedCount > 0 && (
                      <span className="text-amber-700 dark:text-amber-300 font-semibold">
                        <strong>{pendingRouteFromHistory.unmatchedCount}</strong> sem cadastro (ajustar endereço na rota)
                      </span>
                    )}
                    {pendingRouteFromHistory.mergedDuplicatesCount > 0 && (
                      <span className="text-slate-500 dark:text-slate-400">
                        {pendingRouteFromHistory.mergedDuplicatesCount} pedido(s) agrupado(s)
                      </span>
                    )}
                  </div>
                  <div className="max-h-52 overflow-y-auto divide-y divide-emerald-200/50 dark:divide-slate-800 bg-white dark:bg-slate-900">
                    {pendingRouteFromHistory.stops.map(stop => {
                      const isChecked = selectedHistoryStopIds.includes(stop.id);
                      const isUnmatched = pendingRouteFromHistory.unmatchedStopIds.includes(stop.id);
                      return (
                        <label
                          key={stop.id}
                          className="flex items-start gap-2 px-3 py-2 text-xs hover:bg-slate-50 dark:hover:bg-slate-800/60 cursor-pointer"
                        >
                          <input
                            type="checkbox"
                            checked={isChecked}
                            onChange={e => {
                              const checked = e.target.checked;
                              setSelectedHistoryStopIds(prev =>
                                checked
                                  ? prev.includes(stop.id)
                                    ? prev
                                    : [...prev, stop.id]
                                  : prev.filter(id => id !== stop.id)
                              );
                            }}
                            className="mt-0.5 rounded border-slate-300 dark:border-slate-600 accent-emerald-600 cursor-pointer"
                          />
                          <div className="min-w-0 flex-1">
                            <div className="flex items-center gap-1.5 flex-wrap">
                              {stop.code && (
                                <span className="font-['JetBrains_Mono',monospace] text-[10px] font-bold text-slate-500 dark:text-slate-400">
                                  {stop.code}
                                </span>
                              )}
                              <span className="font-bold text-slate-900 dark:text-slate-100 truncate">
                                {stop.name}
                              </span>
                              {stop.priority === 'alta' && (
                                <span className="text-[9.5px] font-extrabold uppercase px-1.5 py-0.5 rounded bg-red-100 dark:bg-red-950/60 text-red-700 dark:text-red-300">
                                  Prioridade
                                </span>
                              )}
                              {isUnmatched && (
                                <span className="text-[9.5px] font-bold px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300">
                                  Sem cadastro
                                </span>
                              )}
                            </div>
                            <div className="text-[10.5px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                              {[
                                stop.obs,
                                stop.address || stop.bairro || stop.cidade
                                  ? [stop.address, stop.bairro, stop.cidade].filter(Boolean).join(' - ')
                                  : stop.cep
                                  ? `CEP ${stop.cep}`
                                  : 'Endereço não informado'
                              ]
                                .filter(Boolean)
                                .join(' · ')}
                            </div>
                          </div>
                        </label>
                      );
                    })}
                  </div>
                </div>
              )}
            </div>
            <div className="px-4 py-3 border-t border-slate-200 dark:border-slate-800 flex justify-end gap-2 shrink-0">
              <button
                type="button"
                onClick={closeNewRouteModal}
                className="h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer"
              >
                Cancelar
              </button>
              <button
                type="submit"
                className="h-9 px-4 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-black cursor-pointer"
              >
                {pendingRouteFromHistory
                  ? `Criar rota (${selectedHistoryStopIds.length})`
                  : 'Criar rota'}
              </button>
            </div>
          </form>
        </div>
      )}

      {/* Romaneio Printable Modal */}
      {draft && (
        <RomaneioPrintModal
          show={showRomaneio}
          route={draft}
          distanceMeters={routePath?.distanceMeters}
          durationSeconds={routePath?.durationSeconds}
          onUpdateField={(field, value) => {
            setDraft(prev => (prev ? { ...prev, [field]: value } : prev));
            setDirty(true);
          }}
          onSaveAndClose={async () => {
            await handleSave();
            setShowRomaneio(false);
          }}
          onClose={() => setShowRomaneio(false)}
        />
      )}
    </div>
  );
};
