import React, { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import {
  ArrowLeft,
  ClipboardList,
  Search,
  History,
  Printer,
  QrCode,
  Copy,
  Check,
  RefreshCw,
  Trash2,
  Save,
  Sun,
  Moon,
  LogIn,
  Calendar,
  ExternalLink,
  X,
  ChevronDown,
  ChevronUp,
  RotateCcw,
  Plus,
  UserPlus,
  Loader2,
  Pencil,
  BarChart3,
  Clock,
  List,
  ListChecks,
  UserMinus,
  MessageSquareWarning,
  CheckCircle2,
  Keyboard,
  Lock,
  Unlock,
  Route as RouteIcon
} from 'lucide-react';
import QRCode from 'react-qr-code';
import {
  DataRow,
  SearchResultItem,
  DailyOrderControlData,
  DailyOrderHistoryRecord,
  DailyOrderRow,
  OrderSeparatorRequest,
  OrderSheetStatus,
  OrderShortageNote,
  ORDER_SHORTAGE_NOTE_MAX_LENGTH
} from '../types';
import {
  getControlePedidosPublicUrl,
  getClientCode,
  getProductCode,
  getName,
  clientExtras,
  highlightText,
  scoreRow
} from '../utils/searchEngine';
import {
  fetchCurrentOrderControl,
  saveCurrentOrderControl,
  archiveAndClearCurrentOrderControl,
  fetchOrderControlHistory,
  updateOrderControlHistoryItem,
  setOrderControlHistoryStatus,
  deleteOrderControlHistoryItem,
  getSaoPauloDateKey,
  formatPtBrDateFromKey,
  createBlankDailyOrderData,
  countFilledDailyOrderRows,
  hasDailyOrderContent,
  fetchSavedSeparators,
  fetchSavedSeparatorEntries,
  fetchSavedSeparatorDepartures,
  fetchSavedBlockedSeparators,
  addSavedSeparator,
  removeSavedSeparator,
  replaceSavedSeparators,
  saveSeparatorEntries,
  saveSeparatorDepartures,
  saveBlockedSeparators,
  isSeparatorBlocked,
  parseSeparatorQueueEntry,
  formatSeparatorWithNumber,
  compareSeparatorsByQueueOrder,
  computePreSeparatorQueue,
  autoAssignQueueToRows,
  getSaoPauloCurrentMinutes,
  getSeparatorShiftStatus,
  sanitizeSeparatorDepartureTime,
  requestOrderSeparation,
  cancelOrderSeparationRequest,
  resolveOrderSeparationRequest,
  saveOrderShortageNote,
  deleteOrderShortageNote,
  normalizeSeparatorName,
  subscribeToOrderControlUpdates,
  applyOrderControlPatch,
  OrderControlPatch,
  OrderControlPatchOp
} from '../utils/orderControlService';
import { ArchivedHistoryMonthlyAnalytics } from './ArchivedHistoryMonthlyAnalytics';

export interface RecentClientSearchEntry {
  key: string;
  code: string;
  name: string;
  fantasia?: string;
  cnpj?: string;
  bairro?: string;
  record: DataRow;
}

export interface SmartClientSearchConfig {
  products: DataRow[];
  clients: DataRow[];
  clientHeaders: string[];
  prodHeaders: string[];
  recentClients: RecentClientSearchEntry[];
  onClearRecent: () => void;
  onSaveRecentClient: (record: DataRow) => void;
  onCopyCode: (item: SearchResultItem) => void;
  onCopyCnpj: (cnpjValue?: string | null) => void;
  onRegisterClient: (target: { code: string; name: string }) => void;
  onPrintClient: (item: { record: DataRow }) => void;
  onAddClientToRoute: (record: DataRow) => void;
  isClientInActiveRoute: (record: DataRow) => boolean;
  clearSignal?: number;
}

interface ControlePedidosViewProps {
  isAdmin: boolean;
  isPublicRoute?: boolean;
  isLoggedIn?: boolean;
  theme: 'light' | 'dark';
  onToggleTheme: () => void;
  onBack?: () => void;
  onGoToLogin?: () => void;
  onToast?: (msg: string) => void;
  clientSuggestions?: string[];
  smartClientSearch?: SmartClientSearchConfig;
  externalOrderData?: { data: DailyOrderControlData; seq: number } | null;
  onCreateRouteFromHistory?: (item: DailyOrderHistoryRecord) => void;
}

type ViewTab = 'lista' | 'historico';
type RowFilter = 'all' | 'filled' | 'pending_sep' | 'solicitacoes' | 'dados';

const HEADER_EXPANDED_STORAGE_KEY = 'sf_order_control_header_expanded_v1';

interface SeparatorColorStyle {
  text: string;
  dot: string;
  printHex: string;
}

// Paleta de cores distintas e neutras/masculinas para separadores — SEM rosa, lilás/roxo ou vermelho (reservado para prioridade)
const SEPARATOR_COLOR_PALETTE: SeparatorColorStyle[] = [
  { text: 'text-blue-700 dark:text-blue-400', dot: 'bg-blue-600 dark:bg-blue-400', printHex: '#1d4ed8' },
  { text: 'text-emerald-700 dark:text-emerald-400', dot: 'bg-emerald-600 dark:bg-emerald-400', printHex: '#047857' },
  { text: 'text-slate-700 dark:text-slate-300', dot: 'bg-slate-600 dark:bg-slate-400', printHex: '#334155' },
  { text: 'text-amber-700 dark:text-amber-400', dot: 'bg-amber-600 dark:bg-amber-400', printHex: '#b45309' },
  { text: 'text-cyan-700 dark:text-cyan-400', dot: 'bg-cyan-600 dark:bg-cyan-400', printHex: '#0e7490' },
  { text: 'text-teal-700 dark:text-teal-400', dot: 'bg-teal-600 dark:bg-teal-400', printHex: '#0f766e' },
  { text: 'text-sky-700 dark:text-sky-400', dot: 'bg-sky-600 dark:bg-sky-400', printHex: '#0369a1' },
  { text: 'text-stone-700 dark:text-stone-300', dot: 'bg-stone-600 dark:bg-stone-400', printHex: '#44403c' },
  { text: 'text-green-800 dark:text-green-400', dot: 'bg-green-700 dark:bg-green-400', printHex: '#166534' },
  { text: 'text-zinc-700 dark:text-zinc-300', dot: 'bg-zinc-600 dark:bg-zinc-400', printHex: '#3f3f46' }
];

function hashSeparatorIndex(normalized: string): number {
  let hash = 0;
  for (let i = 0; i < normalized.length; i++) {
    hash = (hash * 31 + normalized.charCodeAt(i)) >>> 0;
  }
  return hash % SEPARATOR_COLOR_PALETTE.length;
}

export const ControlePedidosView: React.FC<ControlePedidosViewProps> = ({
  isAdmin,
  isPublicRoute = false,
  isLoggedIn = false,
  theme,
  onToggleTheme,
  onBack,
  onGoToLogin,
  onToast,
  clientSuggestions = [],
  smartClientSearch,
  externalOrderData = null,
  onCreateRouteFromHistory
}) => {
  const [orderData, setOrderData] = useState<DailyOrderControlData>(() => createBlankDailyOrderData());
  const [loading, setLoading] = useState<boolean>(true);
  const [saving, setSaving] = useState<boolean>(false);
  const [saveState, setSaveState] = useState<'saved' | 'dirty' | 'saving' | 'error'>('saved');
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [rolloverNotice, setRolloverNotice] = useState<string | null>(null);

  const [activeSubTab, setActiveSubTab] = useState<ViewTab>('lista');
  const [searchTerm, setSearchTerm] = useState('');
  const [smartDropdownOpen, setSmartDropdownOpen] = useState(false);
  const [smartFocusedIndex, setSmartFocusedIndex] = useState(-1);
  const smartSearchWrapRef = useRef<HTMLDivElement>(null);
  const smartSearchInputRef = useRef<HTMLInputElement>(null);
  const lastExternalSeqRef = useRef<number>(0);
  const lastClearSignalRef = useRef<number>(smartClientSearch?.clearSignal ?? 0);
  const [rowFilter, setRowFilter] = useState<RowFilter>('all');
  const [isHeaderExpanded, setIsHeaderExpanded] = useState<boolean>(() => {
    try {
      const saved = localStorage.getItem(HEADER_EXPANDED_STORAGE_KEY);
      return saved === null ? true : saved === 'true';
    } catch {
      return true;
    }
  });

  const toggleHeaderExpanded = useCallback(() => {
    setIsHeaderExpanded(prev => {
      const next = !prev;
      try {
        localStorage.setItem(HEADER_EXPANDED_STORAGE_KEY, String(next));
      } catch {
        // ignore storage errors
      }
      return next;
    });
  }, []);

  // QR Modal & Archive Confirmation
  const [showQrModal, setShowQrModal] = useState(false);
  const [copiedLink, setCopiedLink] = useState(false);
  const [confirmArchive, setConfirmArchive] = useState(false);
  const [archiving, setArchiving] = useState(false);

  // History state (ADM only) & exposed archived sheet state (public + ADM)
  const [historyList, setHistoryList] = useState<DailyOrderHistoryRecord[]>([]);
  const [historyLoading, setHistoryLoading] = useState(false);
  const [historySearch, setHistorySearch] = useState('');
  const [expandedHistoryId, setExpandedHistoryId] = useState<string | null>(null);
  const [historyStatsId, setHistoryStatsId] = useState<string | null>(null);
  const [showMonthlyAnalytics, setShowMonthlyAnalytics] = useState(false);
  const [confirmDeleteHistoryId, setConfirmDeleteHistoryId] = useState<string | null>(null);
  const [editingHistoryId, setEditingHistoryId] = useState<string | null>(null);
  const [historyEditDraft, setHistoryEditDraft] = useState<{
    dateKey: string;
    dateLabel: string;
    status: OrderSheetStatus;
    notaAnterior: string;
    rows: DailyOrderRow[];
  } | null>(null);
  const [historyEditShowAll, setHistoryEditShowAll] = useState(false);
  const [historyExtraVisibleRows, setHistoryExtraVisibleRows] = useState<number[]>([]);
  const [historyEditSaving, setHistoryEditSaving] = useState(false);
  const [focusedHistoryClientIdx, setFocusedHistoryClientIdx] = useState<number | null>(null);
  const [latestArchived, setLatestArchived] = useState<DailyOrderHistoryRecord | null>(null);
  const [activeOpenHistory, setActiveOpenHistory] = useState<DailyOrderHistoryRecord | null>(null);
  const [archivedRequests, setArchivedRequests] = useState<OrderSeparatorRequest[]>([]);
  const [archivedShortageNotes, setArchivedShortageNotes] = useState<OrderShortageNote[]>([]);
  const [publicViewArchived, setPublicViewArchived] = useState(false);
  const [updatingHistoryStatusId, setUpdatingHistoryStatusId] = useState<string | null>(null);
  const [togglingCurrentStatus, setTogglingCurrentStatus] = useState(false);
  const [statusConfirm, setStatusConfirm] = useState<
    | { kind: 'current'; nextStatus: OrderSheetStatus; dateLabel: string }
    | { kind: 'history'; item: DailyOrderHistoryRecord; nextStatus: OrderSheetStatus }
    | null
  >(null);
  const [resolvingArchivedKey, setResolvingArchivedKey] = useState<string | null>(null);

  // Saved separators (ADM manages list; shown on click in SEPARADOR column for ADM & public requests)
  const [savedSeparators, setSavedSeparators] = useState<string[]>([]);
  const [separatorEntries, setSeparatorEntries] = useState<Record<string, string>>({});
  const [separatorDepartures, setSeparatorDepartures] = useState<Record<string, string>>({});
  const [blockedSeparators, setBlockedSeparators] = useState<string[]>([]);
  const [nowSaoPauloMinutes, setNowSaoPauloMinutes] = useState<number>(() =>
    getSaoPauloCurrentMinutes()
  );
  const [separatorRequests, setSeparatorRequests] = useState<OrderSeparatorRequest[]>([]);
  const [shortageNotes, setShortageNotes] = useState<OrderShortageNote[]>([]);
  const [shortageModalRow, setShortageModalRow] = useState<{
    pedido: number;
    cliente: string;
    historyId?: string;
    dateKey?: string;
  } | null>(null);
  const [shortageNoteDraft, setShortageNoteDraft] = useState('');
  const [shortageNoteSaving, setShortageNoteSaving] = useState(false);
  const [shortageNoteDeleting, setShortageNoteDeleting] = useState(false);
  const [shortageNoteError, setShortageNoteError] = useState<string | null>(null);
  const [confirmDeleteNote, setConfirmDeleteNote] = useState(false);
  const [requestingPedido, setRequestingPedido] = useState<number | null>(null);
  const [resolvingPedido, setResolvingPedido] = useState<number | 'all' | null>(null);
  const [showSeparatorsModal, setShowSeparatorsModal] = useState(false);
  const [targetRowForModal, setTargetRowForModal] = useState<number | null>(null);
  const [newSeparatorNumber, setNewSeparatorNumber] = useState('');
  const [newSeparatorInput, setNewSeparatorInput] = useState('');
  const [newSeparatorEntry, setNewSeparatorEntry] = useState('');
  const [newSeparatorDeparture, setNewSeparatorDeparture] = useState('');
  const [editingSeparatorOrig, setEditingSeparatorOrig] = useState<string | null>(null);
  const [editingSeparatorNum, setEditingSeparatorNum] = useState('');
  const [editingSeparatorName, setEditingSeparatorName] = useState('');
  const [editingSeparatorEntry, setEditingSeparatorEntry] = useState('');
  const [editingSeparatorDeparture, setEditingSeparatorDeparture] = useState('');
  const [separatorBusy, setSeparatorBusy] = useState(false);
  const [savingEntryKey, setSavingEntryKey] = useState<string | null>(null);
  const [savingDepartureKey, setSavingDepartureKey] = useState<string | null>(null);
  const [savingBlockedKey, setSavingBlockedKey] = useState<string | null>(null);
  const [removingSeparator, setRemovingSeparator] = useState<string | null>(null);
  const [separatorModalError, setSeparatorModalError] = useState<string | null>(null);
  const [openSepPicker, setOpenSepPicker] = useState<{
    index: number;
    top?: number;
    bottom?: number;
    left: number;
    width: number;
  } | null>(null);
  const [sepFilterActive, setSepFilterActive] = useState(false);
  const [dropdownOrderDrafts, setDropdownOrderDrafts] = useState<Record<string, string>>({});
  const [savingOrderName, setSavingOrderName] = useState<string | null>(null);
  const skipBlurOrderSaveRef = useRef<Record<string, boolean>>({});
  const [focusedClientRowIndex, setFocusedClientRowIndex] = useState<number | null>(null);
  const [focusedCodeRowIndex, setFocusedCodeRowIndex] = useState<number | null>(null);
  const [codeDraft, setCodeDraft] = useState('');
  const [codeHighlightIndex, setCodeHighlightIndex] = useState(0);
  const [codePickerPos, setCodePickerPos] = useState<{
    index: number;
    top?: number;
    bottom?: number;
    left: number;
    width: number;
  } | null>(null);

  const activePublicArchived = useMemo(
    () => (isAdmin ? null : activeOpenHistory || (publicViewArchived ? latestArchived : null)),
    [isAdmin, activeOpenHistory, publicViewArchived, latestArchived]
  );
  const isViewingArchivedPublic = !isAdmin && Boolean(activePublicArchived);
  const displayedOrderData: DailyOrderControlData = isViewingArchivedPublic && activePublicArchived
    ? activePublicArchived
    : orderData;
  const displayedHistoryId = isViewingArchivedPublic && activePublicArchived
    ? activePublicArchived.id
    : undefined;
  const displayedRequests = isViewingArchivedPublic ? archivedRequests : separatorRequests;
  const displayedShortageNotes = isViewingArchivedPublic ? archivedShortageNotes : shortageNotes;

  const dirtyRef = useRef(false);
  const savingRef = useRef(false);
  const hasLoadedRemoteRef = useRef(false);
  const flushAfterSaveRef = useRef(false);
  const pendingOpsRef = useRef<OrderControlPatchOp[]>([]);
  const sseConnectedRef = useRef(false);
  const latestDataRef = useRef<DailyOrderControlData>(orderData);
  const displayedDataRef = useRef<DailyOrderControlData>(displayedOrderData);
  const displayedHistoryIdRef = useRef<string | undefined>(displayedHistoryId);
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const clientInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const codeInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const historyClientInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const sepInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const publicSepButtonRefs = useRef<Array<HTMLButtonElement | null>>([]);
  const obsInputRefs = useRef<Array<HTMLInputElement | null>>([]);
  const sepDropdownRef = useRef<HTMLDivElement | null>(null);
  const codeDropdownRef = useRef<HTMLDivElement | null>(null);
  const codeAppliedRef = useRef(false);
  const sepFocusValueRef = useRef<Record<number, string>>({});
  const savedSeparatorsRef = useRef<string[]>(savedSeparators);
  const separatorEntriesRef = useRef<Record<string, string>>(separatorEntries);
  const separatorDeparturesRef = useRef<Record<string, string>>(separatorDepartures);
  const blockedSeparatorsRef = useRef<string[]>(blockedSeparators);
  const separatorRequestsRef = useRef<OrderSeparatorRequest[]>(separatorRequests);

  useEffect(() => {
    latestDataRef.current = orderData;
  }, [orderData]);

  useEffect(() => {
    savedSeparatorsRef.current = savedSeparators;
  }, [savedSeparators]);

  useEffect(() => {
    separatorEntriesRef.current = separatorEntries;
  }, [separatorEntries]);

  useEffect(() => {
    separatorDeparturesRef.current = separatorDepartures;
  }, [separatorDepartures]);

  useEffect(() => {
    blockedSeparatorsRef.current = blockedSeparators;
  }, [blockedSeparators]);

  useEffect(() => {
    separatorRequestsRef.current = separatorRequests;
  }, [separatorRequests]);

  useEffect(() => {
    displayedDataRef.current = displayedOrderData;
    displayedHistoryIdRef.current = displayedHistoryId;
  }, [displayedOrderData, displayedHistoryId]);

  useEffect(() => {
    if (!latestArchived && publicViewArchived) {
      setPublicViewArchived(false);
    }
  }, [latestArchived, publicViewArchived]);

  const publicUrl = useMemo(() => getControlePedidosPublicUrl(), []);

  const loadCurrent = useCallback(
    async (silent = false, forceRefresh = false) => {
      if (!silent) setLoading(true);
      setErrorMessage(null);
      try {
        const res = await fetchCurrentOrderControl({ isAdmin, forceRefresh });
        hasLoadedRemoteRef.current = true;
        if (!dirtyRef.current || res.rolledOverFrom) {
          setOrderData(res.data);
          dirtyRef.current = false;
          setSaveState('saved');
        }
        if (Array.isArray(res.separators) && res.separators.length > 0) {
          setSavedSeparators(res.separators);
        } else {
          fetchSavedSeparators({ forceRefresh })
            .then(list => setSavedSeparators(list))
            .catch(() => undefined);
        }
        if (res.separatorEntries && typeof res.separatorEntries === 'object') {
          setSeparatorEntries(res.separatorEntries);
        } else {
          fetchSavedSeparatorEntries({ forceRefresh })
            .then(entries => setSeparatorEntries(entries))
            .catch(() => undefined);
        }
        if (res.separatorDepartures && typeof res.separatorDepartures === 'object') {
          setSeparatorDepartures(res.separatorDepartures);
        } else {
          fetchSavedSeparatorDepartures({ forceRefresh })
            .then(deps => setSeparatorDepartures(deps))
            .catch(() => undefined);
        }
        if (Array.isArray(res.blockedSeparators)) {
          setBlockedSeparators(res.blockedSeparators);
        } else {
          fetchSavedBlockedSeparators({ forceRefresh })
            .then(blocked => setBlockedSeparators(blocked))
            .catch(() => undefined);
        }
        if (Array.isArray(res.requests)) {
          setSeparatorRequests(res.requests);
        }
        if (Array.isArray(res.shortageNotes)) {
          setShortageNotes(res.shortageNotes);
        }
        if ('latestArchived' in res) {
          setLatestArchived(res.latestArchived ?? null);
        }
        if ('activeOpenHistory' in res) {
          setActiveOpenHistory(res.activeOpenHistory ?? null);
        }
        if (Array.isArray(res.archivedRequests)) {
          setArchivedRequests(res.archivedRequests);
        }
        if (Array.isArray(res.archivedShortageNotes)) {
          setArchivedShortageNotes(res.archivedShortageNotes);
        }
        if (res.rolledOverFrom) {
          const [y, m, d] = res.rolledOverFrom.split('-');
          const formattedOld = y && m && d ? `${d}/${m}/${y}` : res.rolledOverFrom;
          setRolloverNotice(
            `Novo dia após 00h: os pedidos de ${formattedOld} foram salvos no histórico e a lista de 60 linhas foi limpa automaticamente.`
          );
        }
      } catch (err: any) {
        if (!silent) {
          setErrorMessage(err?.message || 'Não foi possível carregar o Controle de Pedidos.');
        }
      } finally {
        if (!silent) setLoading(false);
      }
    },
    [isAdmin]
  );

  useEffect(() => {
    loadCurrent(false, !isAdmin);
  }, [loadCurrent, isAdmin]);

  // Real-time live sync across tabs & devices (BroadcastChannel + SSE + Firestore onSnapshot)
  useEffect(() => {
    const mergeIncoming = (
      incoming: DailyOrderControlData,
      rolledOverFrom?: string | null,
      source?: 'sse' | 'firestore' | 'broadcast'
    ) => {
      const current = latestDataRef.current;
      const isInitialSnapshot = !hasLoadedRemoteRef.current;
      const isNewerDay = Boolean(incoming.dateKey && current?.dateKey && incoming.dateKey !== current.dateKey);
      // Never let a blank or older partial SSE snapshot from an uninitialized local server wipe out a populated same-day sheet in memory
      if (source === 'sse' && !rolledOverFrom && !isNewerDay && current && hasDailyOrderContent(current)) {
        if (!hasDailyOrderContent(incoming)) {
          return;
        }
        if (
          (savingRef.current || dirtyRef.current || pendingOpsRef.current.length > 0) &&
          countFilledDailyOrderRows(incoming.rows) < countFilledDailyOrderRows(current.rows)
        ) {
          return;
        }
      }
      const isNewerTs =
        isInitialSnapshot ||
        !current?.updatedAt ||
        !incoming.updatedAt ||
        incoming.updatedAt > current.updatedAt ||
        isNewerDay;

      if (!isNewerTs && !rolledOverFrom) return;
      hasLoadedRemoteRef.current = true;

      if (rolledOverFrom || isNewerDay) {
        if (saveTimerRef.current) {
          clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        pendingOpsRef.current = [];
        dirtyRef.current = false;
        setOrderData(incoming);
        setSaveState('saved');
        if (rolledOverFrom) {
          const [y, m, d] = rolledOverFrom.split('-');
          const formattedOld = y && m && d ? `${d}/${m}/${y}` : rolledOverFrom;
          setRolloverNotice(
            `Novo dia após 00h: os pedidos de ${formattedOld} foram salvos no histórico e a lista de 60 linhas foi limpa automaticamente.`
          );
        }
        return;
      }

      // Preserve any locally queued unsaved edits while updating every other row immediately
      if (pendingOpsRef.current.length > 0) {
        const merged = applyOrderControlPatch(incoming, {
          type: 'batch',
          ops: pendingOpsRef.current
        });
        setOrderData(merged);
      } else {
        setOrderData(incoming);
        if (!savingRef.current) {
          dirtyRef.current = false;
          setSaveState('saved');
        }
      }
    };

    const unsubscribe = subscribeToOrderControlUpdates({
      isAdmin,
      onSseStatusChange: connected => {
        sseConnectedRef.current = connected;
      },
      onUpdate: ({
        data,
        separators,
        separatorEntries: nextSeparatorEntries,
        separatorDepartures: nextSeparatorDepartures,
        blockedSeparators: nextBlockedSeparators,
        requests,
        shortageNotes: nextNotes,
        latestArchived: nextLatestArchived,
        activeOpenHistory: nextActiveOpen,
        archivedRequests: nextArchivedReqs,
        archivedShortageNotes: nextArchivedNotes,
        rolledOverFrom,
        source
      }) => {
        if (data) {
          mergeIncoming(data, rolledOverFrom, source);
        }
        if (Array.isArray(separators)) {
          setSavedSeparators(separators);
        }
        if (nextSeparatorEntries && typeof nextSeparatorEntries === 'object') {
          setSeparatorEntries(nextSeparatorEntries);
        }
        if (nextSeparatorDepartures && typeof nextSeparatorDepartures === 'object') {
          setSeparatorDepartures(nextSeparatorDepartures);
        }
        if (Array.isArray(nextBlockedSeparators)) {
          setBlockedSeparators(nextBlockedSeparators);
        }
        if (Array.isArray(requests)) {
          setSeparatorRequests(requests);
        } else if (rolledOverFrom) {
          setSeparatorRequests([]);
        }
        if (Array.isArray(nextNotes)) {
          setShortageNotes(nextNotes);
        } else if (rolledOverFrom) {
          setShortageNotes([]);
        }
        if (nextLatestArchived !== undefined) {
          setLatestArchived(prev => {
            if (!nextLatestArchived || !prev || prev.id !== nextLatestArchived.id) {
              return nextLatestArchived;
            }
            if (!prev.updatedAt || !nextLatestArchived.updatedAt || nextLatestArchived.updatedAt >= prev.updatedAt) {
              return nextLatestArchived;
            }
            return prev;
          });
        }
        if (nextActiveOpen !== undefined) {
          setActiveOpenHistory(prev => {
            if (!nextActiveOpen || !prev || prev.id !== nextActiveOpen.id) {
              return nextActiveOpen;
            }
            if (!prev.updatedAt || !nextActiveOpen.updatedAt || nextActiveOpen.updatedAt >= prev.updatedAt) {
              return nextActiveOpen;
            }
            return prev;
          });
        }
        if (Array.isArray(nextArchivedReqs)) {
          setArchivedRequests(nextArchivedReqs);
        }
        if (Array.isArray(nextArchivedNotes)) {
          setArchivedShortageNotes(nextArchivedNotes);
        }
      }
    });

    return () => {
      unsubscribe();
    };
  }, [isAdmin]);

  // Immediately reflect same-tab order registrations (from smart search / print modal)
  useEffect(() => {
    if (!externalOrderData || externalOrderData.seq === lastExternalSeqRef.current) return;
    lastExternalSeqRef.current = externalOrderData.seq;
    const incoming = externalOrderData.data;
    if (!incoming) return;
    hasLoadedRemoteRef.current = true;
    if (pendingOpsRef.current.length > 0) {
      const merged = applyOrderControlPatch(incoming, {
        type: 'batch',
        ops: pendingOpsRef.current
      });
      setOrderData(merged);
    } else {
      setOrderData(incoming);
      if (!savingRef.current) {
        dirtyRef.current = false;
        setSaveState('saved');
      }
    }
  }, [externalOrderData]);

  // Close smart client search dropdown when clicking outside
  useEffect(() => {
    if (!smartDropdownOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (smartSearchWrapRef.current && !smartSearchWrapRef.current.contains(e.target as Node)) {
        setSmartDropdownOpen(false);
      }
    };
    document.addEventListener('mousedown', handleOutside);
    return () => document.removeEventListener('mousedown', handleOutside);
  }, [smartDropdownOpen]);

  // Clear and refocus smart search bar after print/register completes on this page
  useEffect(() => {
    const sig = smartClientSearch?.clearSignal ?? 0;
    if (sig === lastClearSignalRef.current) return;
    lastClearSignalRef.current = sig;
    setSearchTerm('');
    setSmartFocusedIndex(-1);
    setSmartDropdownOpen(false);
    setTimeout(() => {
      smartSearchInputRef.current?.focus();
    }, 120);
  }, [smartClientSearch?.clearSignal]);

  // Automatic midnight 00h check & fallback polling when SSE is disconnected (paused when tab is hidden)
  useEffect(() => {
    const checkDateOrRefresh = () => {
      if (document.visibilityState !== 'visible') return;
      const todayKey = getSaoPauloDateKey();
      const loadedKey = latestDataRef.current?.dateKey;
      if (loadedKey && loadedKey !== todayKey) {
        if (saveTimerRef.current) {
          clearTimeout(saveTimerRef.current);
          saveTimerRef.current = null;
        }
        pendingOpsRef.current = [];
        dirtyRef.current = false;
        loadCurrent(true, true);
        return;
      }
      if (!sseConnectedRef.current && !savingRef.current && pendingOpsRef.current.length === 0) {
        loadCurrent(true, true);
      }
    };

    const interval = setInterval(checkDateOrRefresh, 8_000);
    const onFocus = () => {
      if (!savingRef.current && pendingOpsRef.current.length === 0) {
        loadCurrent(true, true);
      }
    };
    const onVisibility = () => {
      if (document.visibilityState === 'visible') onFocus();
    };

    window.addEventListener('focus', onFocus);
    document.addEventListener('visibilitychange', onVisibility);
    return () => {
      clearInterval(interval);
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    };
  }, [loadCurrent]);

  useEffect(() => {
    return () => {
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, []);

  // Close separator picker on outside click, scroll or resize
  useEffect(() => {
    if (!openSepPicker) return;

    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (sepDropdownRef.current?.contains(target)) return;
      const activeInput = sepInputRefs.current[openSepPicker.index];
      if (activeInput?.contains(target)) return;
      const activePublicBtn = publicSepButtonRefs.current[openSepPicker.index];
      if (activePublicBtn?.contains(target)) return;
      const toggleBtn = (target as HTMLElement)?.closest?.(`[data-sep-toggle="${openSepPicker.index}"]`);
      if (toggleBtn) return;
      const activeEl = document.activeElement;
      if (activeEl instanceof HTMLInputElement && sepDropdownRef.current?.contains(activeEl)) {
        activeEl.blur();
      }
      setOpenSepPicker(null);
    };

    const handleScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (target && sepDropdownRef.current?.contains(target)) return;
      setOpenSepPicker(null);
    };

    const handleResize = () => setOpenSepPicker(null);

    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('scroll', handleScroll, { capture: true, passive: true });
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('scroll', handleScroll, { capture: true });
      window.removeEventListener('resize', handleResize);
    };
  }, [openSepPicker]);

  useEffect(() => {
    if (!openSepPicker) {
      setDropdownOrderDrafts({});
    }
  }, [openSepPicker]);

  // Keep São Paulo clock live so fixed departure times auto-adjust the queue in real time
  useEffect(() => {
    const updateClock = () => setNowSaoPauloMinutes(getSaoPauloCurrentMinutes());
    updateClock();
    const timer = window.setInterval(updateClock, 30_000);
    return () => window.clearInterval(timer);
  }, []);

  // Close inline code lookup dropdown on outside click, scroll or resize
  useEffect(() => {
    if (!codePickerPos) return;

    const handleMouseDown = (e: MouseEvent) => {
      const target = e.target as Node | null;
      if (!target) return;
      if (codeDropdownRef.current?.contains(target)) return;
      const activeInput = codeInputRefs.current[codePickerPos.index];
      if (activeInput?.contains(target)) return;
      setCodePickerPos(null);
    };

    const handleScroll = (e: Event) => {
      const target = e.target as Node | null;
      if (target && codeDropdownRef.current?.contains(target)) return;
      setCodePickerPos(null);
    };

    const handleResize = () => setCodePickerPos(null);

    document.addEventListener('mousedown', handleMouseDown);
    window.addEventListener('scroll', handleScroll, { capture: true, passive: true });
    window.addEventListener('resize', handleResize);
    return () => {
      document.removeEventListener('mousedown', handleMouseDown);
      window.removeEventListener('scroll', handleScroll, { capture: true });
      window.removeEventListener('resize', handleResize);
    };
  }, [codePickerPos]);

  const persistNow = useCallback(
    async (
      dataToSave: DailyOrderControlData,
      showToastOnSuccess = false,
      patch?: OrderControlPatch
    ) => {
      if (!isAdmin) return;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }

      savingRef.current = true;
      setSaving(true);
      setSaveState('saving');
      setErrorMessage(null);

      let saveSucceeded = false;
      try {
        const res = await saveCurrentOrderControl({
          dateKey: dataToSave.dateKey,
          notaAnterior: dataToSave.notaAnterior,
          rows: dataToSave.rows,
          ...(dataToSave.status ? { status: dataToSave.status } : {}),
          patch
        });

        saveSucceeded = true;
        if (res.conflictRollover) {
          pendingOpsRef.current = [];
          dirtyRef.current = false;
          setOrderData(res.data);
          setSaveState('saved');
          setRolloverNotice(
            'Virada de dia (00h) detectada: a lista anterior foi salva no histórico e uma nova planilha limpa foi aberta para hoje.'
          );
          onToast?.('Dia virado após 00h — nova lista limpa iniciada.');
          return;
        }

        if (pendingOpsRef.current.length > 0) {
          const merged = applyOrderControlPatch(res.data, {
            type: 'batch',
            ops: pendingOpsRef.current
          });
          setOrderData(merged);
        } else {
          dirtyRef.current = false;
          setOrderData(res.data);
          setSaveState('saved');
        }

        if (showToastOnSuccess) {
          onToast?.('Lista de Controle de Pedidos salva.');
        }
      } catch (err: any) {
        const msg = err?.message || 'Erro ao salvar alterações.';
        setSaveState('error');
        setErrorMessage(msg);
        onToast?.(msg);
      } finally {
        savingRef.current = false;
        setSaving(false);
        if (saveSucceeded && flushAfterSaveRef.current && pendingOpsRef.current.length > 0) {
          flushAfterSaveRef.current = false;
          const nextOps = pendingOpsRef.current;
          pendingOpsRef.current = [];
          const nextPatch: OrderControlPatch =
            nextOps.length === 1 ? nextOps[0] : { type: 'batch', ops: nextOps };
          void persistNow(latestDataRef.current, false, nextPatch);
        } else {
          flushAfterSaveRef.current = false;
        }
      }
    },
    [isAdmin, onToast]
  );

  const enqueuePatchOp = useCallback((op: OrderControlPatchOp) => {
    const queue = pendingOpsRef.current;
    if (op.type === 'nota') {
      pendingOpsRef.current = [...queue.filter(q => q.type !== 'nota'), op];
      return;
    }
    if (op.type === 'status') {
      pendingOpsRef.current = [...queue.filter(q => q.type !== 'status'), op];
      return;
    }
    if (op.type === 'clear_row') {
      pendingOpsRef.current = [
        ...queue.filter(q => !((q.type === 'row' || q.type === 'clear_row') && q.index === op.index)),
        op
      ];
      return;
    }
    // Merge row field updates for the same row index
    const existingIdx = queue.findIndex(q => q.type === 'row' && q.index === op.index);
    if (existingIdx >= 0) {
      const existing = queue[existingIdx] as Extract<OrderControlPatchOp, { type: 'row' }>;
      const nextQueue = [...queue];
      nextQueue[existingIdx] = {
        type: 'row',
        index: op.index,
        fields: { ...existing.fields, ...op.fields }
      };
      pendingOpsRef.current = nextQueue;
      return;
    }
    pendingOpsRef.current = [...queue, op];
  }, []);

  const flushPendingOps = useCallback(
    async (showToastOnSuccess = false) => {
      if (!isAdmin) return;
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (pendingOpsRef.current.length === 0) return;
      if (savingRef.current) {
        flushAfterSaveRef.current = true;
        return;
      }
      const ops = pendingOpsRef.current;
      pendingOpsRef.current = [];
      const patch: OrderControlPatch = ops.length === 1 ? ops[0] : { type: 'batch', ops };
      await persistNow(latestDataRef.current, showToastOnSuccess, patch);
    },
    [isAdmin, persistNow]
  );

  const schedulePatchSave = useCallback(
    (op: OrderControlPatchOp, immediate = false) => {
      if (!isAdmin) return;
      enqueuePatchOp(op);
      dirtyRef.current = true;
      setSaveState('dirty');
      if (saveTimerRef.current) {
        clearTimeout(saveTimerRef.current);
        saveTimerRef.current = null;
      }
      if (immediate) {
        void flushPendingOps(false);
        return;
      }
      saveTimerRef.current = setTimeout(() => {
        void flushPendingOps(false);
      }, 350);
    },
    [isAdmin, enqueuePatchOp, flushPendingOps]
  );

  const runAutoQueueAssign = useCallback(
    (
      baseRows: DailyOrderRow[],
      options?: {
        excludeRowIndices?: number[];
        blockedOverride?: string[];
        immediate?: boolean;
      }
    ) => {
      if (!isAdmin) return { rows: baseRows, assignments: [] as Array<{ index: number; pedido: number; separador: string }> };
      const result = autoAssignQueueToRows(
        baseRows,
        savedSeparatorsRef.current,
        separatorRequestsRef.current,
        {
          separatorEntries: separatorEntriesRef.current,
          separatorDepartures: separatorDeparturesRef.current,
          blockedSeparators: options?.blockedOverride ?? blockedSeparatorsRef.current,
          nowMinutes: getSaoPauloCurrentMinutes(),
          excludeRowIndices: options?.excludeRowIndices
        }
      );
      if (result.changedIndices.length > 0) {
        const updated: DailyOrderControlData = {
          ...latestDataRef.current,
          rows: result.rows
        };
        latestDataRef.current = updated;
        setOrderData(updated);
        for (const a of result.assignments) {
          enqueuePatchOp({
            type: 'row',
            index: a.index,
            fields: { separador: a.separador, separado: false }
          });
        }
        dirtyRef.current = true;
        setSaveState('dirty');
      }
      if (options?.immediate && pendingOpsRef.current.length > 0) {
        void flushPendingOps(false);
      }
      return { rows: result.rows, assignments: result.assignments };
    },
    [isAdmin, enqueuePatchOp, flushPendingOps]
  );

  const handleNotaChange = (val: string) => {
    if (!isAdmin) return;
    const upper = val.toUpperCase();
    const updated: DailyOrderControlData = {
      ...latestDataRef.current,
      notaAnterior: upper
    };
    latestDataRef.current = updated;
    setOrderData(updated);
    schedulePatchSave({ type: 'nota', notaAnterior: upper }, false);
  };

  const handleRowFieldChange = (
    index: number,
    field: 'cliente' | 'separador' | 'obs',
    value: string
  ) => {
    if (!isAdmin) return;
    const upper = value.toUpperCase();
    const nextRows = [...latestDataRef.current.rows];
    if (!nextRows[index]) return;
    const shouldResetSeparado = field === 'separador' && !upper.trim();
    nextRows[index] = {
      ...nextRows[index],
      [field]: upper,
      ...(shouldResetSeparado ? { separado: false } : {})
    };
    const updated: DailyOrderControlData = {
      ...latestDataRef.current,
      rows: nextRows
    };
    latestDataRef.current = updated;
    setOrderData(updated);
    schedulePatchSave(
      {
        type: 'row',
        index,
        fields: shouldResetSeparado
          ? { [field]: upper, separado: false }
          : { [field]: upper }
      },
      false
    );
  };

  const handleRowPriorityToggle = (index: number, checked: boolean) => {
    if (!isAdmin) return;
    const nextRows = [...latestDataRef.current.rows];
    if (!nextRows[index]) return;
    nextRows[index] = {
      ...nextRows[index],
      prioridade: checked
    };
    const updated: DailyOrderControlData = {
      ...latestDataRef.current,
      rows: nextRows
    };
    latestDataRef.current = updated;
    setOrderData(updated);
    schedulePatchSave({ type: 'row', index, fields: { prioridade: checked } }, true);
  };

  const handleRowSeparadoToggle = (index: number, checked: boolean) => {
    if (!isAdmin) return;
    const nextRows = [...latestDataRef.current.rows];
    const targetRow = nextRows[index];
    if (!targetRow) return;
    if (checked && !targetRow.cliente.trim() && !targetRow.separador.trim()) {
      return;
    }
    nextRows[index] = {
      ...targetRow,
      separado: checked
    };
    const updated: DailyOrderControlData = {
      ...latestDataRef.current,
      rows: nextRows
    };
    latestDataRef.current = updated;
    setOrderData(updated);
    enqueuePatchOp({ type: 'row', index, fields: { separado: checked } });
    dirtyRef.current = true;
    setSaveState('dirty');
    if (checked) {
      const assigned = runAutoQueueAssign(nextRows, { immediate: true });
      if (assigned.assignments.length > 0) {
        const first = assigned.assignments[0];
        onToast?.(
          assigned.assignments.length === 1
            ? `Fila automática: Pedido Nº ${first.pedido} → ${first.separador}.`
            : `Fila automática: ${assigned.assignments.length} pedidos atribuídos.`
        );
      }
    } else {
      void flushPendingOps(false);
    }
  };

  const handleRowDigitandoToggle = (index: number, checked: boolean) => {
    if (!isAdmin) return;
    const nextRows = [...latestDataRef.current.rows];
    const targetRow = nextRows[index];
    if (!targetRow) return;
    nextRows[index] = {
      ...targetRow,
      digitando: checked
    };
    const updated: DailyOrderControlData = {
      ...latestDataRef.current,
      rows: nextRows
    };
    latestDataRef.current = updated;
    setOrderData(updated);
    enqueuePatchOp({ type: 'row', index, fields: { digitando: checked } });
    dirtyRef.current = true;
    setSaveState('dirty');
    if (!checked) {
      const assigned = runAutoQueueAssign(nextRows, { immediate: true });
      const selfAssign = assigned.assignments.find(a => a.index === index);
      if (selfAssign) {
        onToast?.(
          `Pedido Nº ${targetRow.pedido} liberado e atribuído a ${selfAssign.separador}.`
        );
      } else {
        onToast?.(`Pedido Nº ${targetRow.pedido} liberado para separação.`);
      }
    } else {
      void flushPendingOps(false);
    }
  };

  const handleClearRow = (index: number) => {
    if (!isAdmin) return;
    const nextRows = [...latestDataRef.current.rows];
    const targetRow = nextRows[index];
    if (!targetRow) return;
    nextRows[index] = {
      pedido: targetRow.pedido,
      cliente: '',
      separador: '',
      obs: '',
      prioridade: false,
      separado: false,
      digitando: false
    };
    const updated: DailyOrderControlData = {
      ...latestDataRef.current,
      rows: nextRows
    };
    latestDataRef.current = updated;
    setOrderData(updated);
    setSeparatorRequests(prev => prev.filter(r => !(r.status === 'pendente' && r.pedido === targetRow.pedido)));
    setShortageNotes(prev => prev.filter(n => n.pedido !== targetRow.pedido));
    enqueuePatchOp({ type: 'clear_row', index });
    dirtyRef.current = true;
    setSaveState('dirty');
    runAutoQueueAssign(nextRows, { excludeRowIndices: [index], immediate: true });
    onToast?.(`Linha ${targetRow.pedido} limpa para lançamento manual.`);
    requestAnimationFrame(() => {
      focusClientRow(index);
    });
  };

  const indexedCodeClients = useMemo(() => {
    if (!isAdmin || !smartClientSearch?.clients?.length) return [];
    const seen = new Set<string>();
    const list: Array<{
      code: string;
      normCode: string;
      name: string;
      normName: string;
      fantasia: string;
      bairro: string;
      normCnpj: string;
      formatted: string;
    }> = [];
    for (const rec of smartClientSearch.clients) {
      const rawCode = getClientCode(rec, smartClientSearch.clientHeaders).trim().toUpperCase();
      const rawName = getName(
        { category: 'clientes', record: rec },
        smartClientSearch.prodHeaders,
        smartClientSearch.clientHeaders
      )
        .trim()
        .toUpperCase();
      if (!rawCode && !rawName) continue;
      const normCode = rawCode.toLowerCase().replace(/[^a-z0-9]/g, '');
      const dedupeKey = `${normCode}|${rawName}`;
      if (seen.has(dedupeKey)) continue;
      seen.add(dedupeKey);
      const extras = clientExtras(rec);
      const formatted = (rawCode ? `${rawCode} - ${rawName}` : rawName).slice(0, 140).toUpperCase();
      list.push({
        code: rawCode,
        normCode,
        name: rawName,
        normName: rawName.toLowerCase(),
        fantasia: String(extras.fantasia || '').trim().toUpperCase(),
        bairro: String(extras.bairro || '').trim(),
        normCnpj: String(extras.cnpj || '').toLowerCase().replace(/[^a-z0-9]/g, ''),
        formatted
      });
    }
    return list;
  }, [isAdmin, smartClientSearch]);

  const codeLookupMatches = useMemo(() => {
    if (focusedCodeRowIndex === null || !indexedCodeClients.length) return [];
    const trimmed = codeDraft.trim();
    if (!trimmed) {
      // Show recent searched clients first when empty for quick selection
      const recent = smartClientSearch?.recentClients || [];
      const fromRecent: typeof indexedCodeClients = [];
      const usedCodes = new Set<string>();
      for (const rc of recent) {
        const rcNormCode = String(rc.code || '').toLowerCase().replace(/[^a-z0-9]/g, '');
        const found = indexedCodeClients.find(
          c => (rcNormCode && c.normCode === rcNormCode) || c.name === rc.name.trim().toUpperCase()
        );
        if (found && !usedCodes.has(found.formatted)) {
          usedCodes.add(found.formatted);
          fromRecent.push(found);
        }
        if (fromRecent.length >= 6) break;
      }
      return fromRecent;
    }

    const lowerQ = trimmed.toLowerCase();
    const normQ = lowerQ.replace(/[^a-z0-9]/g, '');
    const scored: Array<{ entry: (typeof indexedCodeClients)[number]; rank: number }> = [];

    for (const entry of indexedCodeClients) {
      if (normQ && entry.normCode === normQ) {
        scored.push({ entry, rank: 0 });
      } else if (normQ && entry.normCode.startsWith(normQ)) {
        scored.push({ entry, rank: 1 });
      } else if (normQ && entry.normCode.includes(normQ)) {
        scored.push({ entry, rank: 2 });
      } else if (entry.normName.includes(lowerQ) || entry.fantasia.toLowerCase().includes(lowerQ)) {
        scored.push({ entry, rank: 3 });
      } else if (normQ.length >= 4 && entry.normCnpj.includes(normQ)) {
        scored.push({ entry, rank: 4 });
      }
    }

    scored.sort((a, b) => a.rank - b.rank || a.entry.code.localeCompare(b.entry.code));
    return scored.slice(0, 8).map(s => s.entry);
  }, [focusedCodeRowIndex, codeDraft, indexedCodeClients, smartClientSearch]);

  const updateCodePickerPosition = useCallback((index: number, el?: HTMLElement | null) => {
    const target = el || codeInputRefs.current[index];
    if (!target) return;
    const rect = target.getBoundingClientRect();
    const isNarrow = window.innerWidth < 640;
    const width = isNarrow
      ? Math.min(window.innerWidth - 16, 340)
      : Math.min(window.innerWidth - 16, 380);
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    if (spaceBelow < 240 && spaceAbove > spaceBelow) {
      setCodePickerPos({
        index,
        bottom: window.innerHeight - rect.top + 4,
        left,
        width
      });
    } else {
      setCodePickerPos({
        index,
        top: rect.bottom + 4,
        left,
        width
      });
    }
  }, []);

  const focusClientRow = useCallback((index: number) => {
    setFocusedCodeRowIndex(null);
    setCodePickerPos(null);
    setFocusedClientRowIndex(index);
    requestAnimationFrame(() => {
      clientInputRefs.current[index]?.focus();
    });
  }, []);

  const focusCodeRow = useCallback(
    (index: number) => {
      if (!isAdmin) return;
      const row = latestDataRef.current.rows[index];
      if (!row) return;
      const parsed = splitClienteCodeAndName(row.cliente);
      setFocusedClientRowIndex(null);
      setOpenSepPicker(null);
      codeAppliedRef.current = false;
      setCodeDraft(parsed.hasCode ? parsed.code : '');
      setCodeHighlightIndex(0);
      setFocusedCodeRowIndex(index);
      requestAnimationFrame(() => {
        const input = codeInputRefs.current[index];
        if (input) {
          input.focus();
          input.select();
          updateCodePickerPosition(index, input);
        }
      });
    },
    [isAdmin, updateCodePickerPosition]
  );

  const applyClientMatchToRow = useCallback(
    (
      index: number,
      entry: { code: string; name: string; formatted: string },
      options?: { advanceNext?: boolean; showToast?: boolean }
    ) => {
      if (!isAdmin) return;
      const nextRows = [...latestDataRef.current.rows];
      const targetRow = nextRows[index];
      if (!targetRow) return;
      codeAppliedRef.current = true;
      nextRows[index] = {
        ...targetRow,
        cliente: entry.formatted
      };
      const updated: DailyOrderControlData = {
        ...latestDataRef.current,
        rows: nextRows
      };
      latestDataRef.current = updated;
      setOrderData(updated);
      setFocusedCodeRowIndex(null);
      setCodePickerPos(null);
      setCodeDraft('');
      enqueuePatchOp({ type: 'row', index, fields: { cliente: entry.formatted } });
      dirtyRef.current = true;
      setSaveState('dirty');
      const assigned = runAutoQueueAssign(nextRows, { immediate: true });
      const selfAssign = assigned.assignments.find(a => a.index === index);
      if (options?.showToast) {
        const baseMsg = entry.code
          ? `Pedido ${targetRow.pedido}: ${entry.code} - ${entry.name}`
          : `Pedido ${targetRow.pedido}: ${entry.name}`;
        onToast?.(selfAssign ? `${baseMsg} → ${selfAssign.separador}` : baseMsg);
      }
      if (options?.advanceNext && index + 1 < nextRows.length) {
        requestAnimationFrame(() => {
          focusCodeRow(index + 1);
        });
      }
    },
    [isAdmin, enqueuePatchOp, runAutoQueueAssign, onToast, focusCodeRow]
  );

  const commitManualCodeValue = useCallback(
    (index: number, rawCode: string) => {
      if (!isAdmin) return;
      const nextRows = [...latestDataRef.current.rows];
      const targetRow = nextRows[index];
      if (!targetRow) return;
      const trimmed = rawCode.trim().toUpperCase();
      const parsed = splitClienteCodeAndName(targetRow.cliente);
      let nextCliente = targetRow.cliente;
      if (!trimmed) {
        nextCliente = parsed.hasCode ? parsed.name.trim().toUpperCase() : targetRow.cliente;
      } else if (parsed.hasCode) {
        nextCliente = `${trimmed} - ${parsed.name.trim()}`.slice(0, 140).toUpperCase();
      } else if (parsed.name.trim()) {
        nextCliente = `${trimmed} - ${parsed.name.trim()}`.slice(0, 140).toUpperCase();
      } else {
        nextCliente = `${trimmed} - `.slice(0, 140).toUpperCase();
      }
      if (nextCliente === targetRow.cliente) return;
      nextRows[index] = {
        ...targetRow,
        cliente: nextCliente
      };
      const updated: DailyOrderControlData = {
        ...latestDataRef.current,
        rows: nextRows
      };
      latestDataRef.current = updated;
      setOrderData(updated);
      schedulePatchSave({ type: 'row', index, fields: { cliente: nextCliente } }, true);
    },
    [isAdmin, schedulePatchSave]
  );

  const handleCodeInputChange = useCallback(
    (index: number, rawValue: string) => {
      const upper = rawValue.toUpperCase();
      const prevTrim = codeDraft.trim();
      setCodeDraft(upper);
      setCodeHighlightIndex(0);
      updateCodePickerPosition(index);

      // Auto-fill code + client immediately when typing forward hits a unique exact code match
      const nextTrim = upper.trim();
      if (nextTrim.length > prevTrim.length && indexedCodeClients.length > 0) {
        const normQ = nextTrim.toLowerCase().replace(/[^a-z0-9]/g, '');
        if (normQ.length >= 2) {
          const exact = indexedCodeClients.find(c => c.normCode === normQ);
          if (exact) {
            const hasLongerPrefix = indexedCodeClients.some(
              c => c.normCode !== normQ && c.normCode.startsWith(normQ)
            );
            if (!hasLongerPrefix) {
              applyClientMatchToRow(index, exact, { advanceNext: false, showToast: true });
            }
          }
        }
      }
    },
    [codeDraft, indexedCodeClients, updateCodePickerPosition, applyClientMatchToRow]
  );

  const handleCodeInputBlur = useCallback(
    (index: number) => {
      if (codeAppliedRef.current) {
        codeAppliedRef.current = false;
        setFocusedCodeRowIndex(prev => (prev === index ? null : prev));
        setCodePickerPos(null);
        return;
      }
      const trimmed = codeDraft.trim().toUpperCase();
      const normQ = trimmed.toLowerCase().replace(/[^a-z0-9]/g, '');
      const exact = normQ
        ? indexedCodeClients.find(c => c.normCode === normQ)
        : undefined;
      if (exact) {
        applyClientMatchToRow(index, exact, { advanceNext: false, showToast: true });
        return;
      }
      commitManualCodeValue(index, trimmed);
      setFocusedCodeRowIndex(prev => (prev === index ? null : prev));
      setCodePickerPos(null);
    },
    [codeDraft, indexedCodeClients, applyClientMatchToRow, commitManualCodeValue]
  );

  const handleCodeInputKeyDown = useCallback(
    (e: React.KeyboardEvent<HTMLInputElement>, index: number) => {
      if (e.key === 'ArrowDown' && codeLookupMatches.length > 0) {
        e.preventDefault();
        setCodeHighlightIndex(prev => (prev + 1) % codeLookupMatches.length);
        return;
      }
      if (e.key === 'ArrowUp' && codeLookupMatches.length > 0) {
        e.preventDefault();
        setCodeHighlightIndex(prev =>
          prev <= 0 ? codeLookupMatches.length - 1 : prev - 1
        );
        return;
      }
      if (e.key === 'Escape') {
        e.preventDefault();
        codeAppliedRef.current = true;
        setFocusedCodeRowIndex(null);
        setCodePickerPos(null);
        return;
      }
      if (e.key === 'Enter') {
        e.preventDefault();
        const trimmed = codeDraft.trim();
        if (codeLookupMatches.length > 0 && (trimmed || codeHighlightIndex >= 0)) {
          const picked = codeLookupMatches[codeHighlightIndex] || codeLookupMatches[0];
          if (picked && trimmed) {
            applyClientMatchToRow(index, picked, { advanceNext: true, showToast: true });
            return;
          }
        }
        if (trimmed) {
          codeAppliedRef.current = true;
          commitManualCodeValue(index, trimmed);
          setFocusedCodeRowIndex(null);
          setCodePickerPos(null);
          focusClientRow(index);
          return;
        }
        if (index + 1 < latestDataRef.current.rows.length) {
          codeAppliedRef.current = true;
          focusCodeRow(index + 1);
        }
        return;
      }
      if (e.key === 'Tab' && !e.shiftKey) {
        const trimmed = codeDraft.trim();
        if (trimmed) {
          e.preventDefault();
          const normQ = trimmed.toLowerCase().replace(/[^a-z0-9]/g, '');
          const exact = indexedCodeClients.find(c => c.normCode === normQ);
          if (exact) {
            applyClientMatchToRow(index, exact, { advanceNext: false, showToast: true });
          } else if (codeLookupMatches[codeHighlightIndex]) {
            applyClientMatchToRow(index, codeLookupMatches[codeHighlightIndex], {
              advanceNext: false,
              showToast: true
            });
          } else {
            codeAppliedRef.current = true;
            commitManualCodeValue(index, trimmed);
            setFocusedCodeRowIndex(null);
            setCodePickerPos(null);
          }
          focusClientRow(index);
        }
      }
    },
    [
      codeDraft,
      codeHighlightIndex,
      codeLookupMatches,
      indexedCodeClients,
      applyClientMatchToRow,
      commitManualCodeValue,
      focusClientRow,
      focusCodeRow
    ]
  );

  const openSeparatorDropdown = useCallback((index: number, el: HTMLElement | null) => {
    if (!el) return;
    if (!isAdmin) {
      const targetRow = displayedDataRef.current.rows[index];
      if (!targetRow || !targetRow.cliente.trim() || targetRow.separador.trim()) return;
      if (targetRow.digitando && !targetRow.separado) return;
    }
    const rect = el.getBoundingClientRect();
    const isNarrow = window.innerWidth < 640;
    const width = isNarrow
      ? Math.min(window.innerWidth - 16, Math.max(rect.width, 320))
      : Math.min(window.innerWidth - 16, Math.max(rect.width, isAdmin ? 468 : 356));
    const left = Math.max(8, Math.min(rect.left, window.innerWidth - width - 8));
    const spaceBelow = window.innerHeight - rect.bottom;
    const spaceAbove = rect.top;
    if (spaceBelow < 260 && spaceAbove > spaceBelow) {
      setOpenSepPicker({
        index,
        bottom: window.innerHeight - rect.top + 4,
        left,
        width
      });
    } else {
      setOpenSepPicker({
        index,
        top: rect.bottom + 4,
        left,
        width
      });
    }
    setSepFilterActive(false);
  }, [isAdmin]);

  const handleSelectSavedSeparator = useCallback(
    (index: number, value: string) => {
      if (!isAdmin) return;
      const upper = value.toUpperCase();
      const nextRows = [...latestDataRef.current.rows];
      if (!nextRows[index]) return;
      const prevSep = normalizeSeparatorName(nextRows[index].separador);
      const nextSep = normalizeSeparatorName(upper);
      const resetSeparado = !nextSep || nextSep !== prevSep;
      nextRows[index] = {
        ...nextRows[index],
        separador: upper,
        ...(resetSeparado ? { separado: false } : {})
      };
      const updated: DailyOrderControlData = {
        ...latestDataRef.current,
        rows: nextRows
      };
      latestDataRef.current = updated;
      setOrderData(updated);
      if (upper.trim()) {
        const pedidoNum = nextRows[index].pedido;
        setSeparatorRequests(prev =>
          prev.filter(r => !(r.status === 'pendente' && r.pedido === pedidoNum))
        );
      }
      enqueuePatchOp({
        type: 'row',
        index,
        fields: resetSeparado ? { separador: upper, separado: false } : { separador: upper }
      });
      dirtyRef.current = true;
      setSaveState('dirty');
      const changedSep = nextSep !== prevSep;
      if (changedSep && prevSep) {
        const assigned = runAutoQueueAssign(nextRows, {
          excludeRowIndices: !nextSep ? [index] : undefined,
          immediate: true
        });
        if (assigned.assignments.length > 0) {
          const first = assigned.assignments[0];
          onToast?.(
            assigned.assignments.length === 1
              ? `Fila automática: Pedido Nº ${first.pedido} → ${first.separador}.`
              : `Fila automática: ${assigned.assignments.length} pedidos atribuídos.`
          );
        }
      } else {
        void flushPendingOps(false);
      }
      setOpenSepPicker(null);
      setSepFilterActive(false);
    },
    [isAdmin, enqueuePatchOp, runAutoQueueAssign, flushPendingOps, onToast]
  );

  const handlePublicRequestSeparator = useCallback(
    async (index: number, sepName: string) => {
      if (isAdmin) return;
      const targetSheet = displayedDataRef.current;
      const targetHistoryId = displayedHistoryIdRef.current;
      const targetRow = targetSheet.rows[index];
      if (!targetRow || !targetRow.cliente.trim()) {
        onToast?.('Este pedido não possui cliente preenchido.');
        return;
      }
      if (targetRow.separador.trim()) {
        onToast?.(
          targetRow.separado
            ? `Este pedido já foi separado por ${targetRow.separador}.`
            : `Este pedido já está em separação por ${targetRow.separador}.`
        );
        setOpenSepPicker(null);
        return;
      }
      if (targetRow.digitando && !targetRow.separado) {
        onToast?.('Este pedido está em digitação e ainda não foi liberado para separação.');
        setOpenSepPicker(null);
        return;
      }
      const cleanSep = normalizeSeparatorName(sepName);
      if (!cleanSep || !savedSeparators.includes(cleanSep)) {
        onToast?.('Escolha um nome válido da lista criada pelo administrador.');
        return;
      }
      if (isSeparatorBlocked(cleanSep, blockedSeparators)) {
        onToast?.('Este separador está bloqueado pelo administrador no momento.');
        return;
      }
      setRequestingPedido(targetRow.pedido);
      try {
        const res = await requestOrderSeparation({
          dateKey: targetSheet.dateKey,
          ...(targetHistoryId ? { historyId: targetHistoryId } : {}),
          pedido: targetRow.pedido,
          cliente: targetRow.cliente,
          separador: cleanSep
        });
        if (targetHistoryId) {
          setArchivedRequests(res.requests);
        } else {
          setSeparatorRequests(res.requests);
        }
        setOpenSepPicker(null);
        onToast?.(`Solicitação enviada: Pedido ${targetRow.pedido} → ${cleanSep}. Aguardando aprovação do ADM.`);
      } catch (err: any) {
        onToast?.(err?.message || 'Não foi possível enviar a solicitação.');
      } finally {
        setRequestingPedido(null);
      }
    },
    [isAdmin, savedSeparators, blockedSeparators, onToast]
  );

  const handlePublicCancelRequest = useCallback(
    async (index: number) => {
      if (isAdmin) return;
      const targetSheet = displayedDataRef.current;
      const targetHistoryId = displayedHistoryIdRef.current;
      const targetRow = targetSheet.rows[index];
      if (!targetRow) return;
      setRequestingPedido(targetRow.pedido);
      try {
        const res = await cancelOrderSeparationRequest({
          dateKey: targetSheet.dateKey,
          ...(targetHistoryId ? { historyId: targetHistoryId } : {}),
          pedido: targetRow.pedido
        });
        if (targetHistoryId) {
          setArchivedRequests(res.requests);
        } else {
          setSeparatorRequests(res.requests);
        }
        setOpenSepPicker(null);
        onToast?.(`Solicitação do Pedido ${targetRow.pedido} cancelada.`);
      } catch (err: any) {
        onToast?.(err?.message || 'Não foi possível cancelar a solicitação.');
      } finally {
        setRequestingPedido(null);
      }
    },
    [isAdmin, onToast]
  );

  const handleAdminResolveRequest = useCallback(
    async (action: 'accept' | 'reject', pedido?: number, acceptAll = false) => {
      if (!isAdmin) return;
      setResolvingPedido(acceptAll ? 'all' : pedido ?? null);
      try {
        const res = await resolveOrderSeparationRequest({
          action,
          pedido,
          acceptAll,
          currentData: latestDataRef.current,
          requests: separatorRequests
        });
        setOrderData(res.data);
        setSeparatorRequests(res.requests);
        if (acceptAll) {
          onToast?.(`${res.resolvedCount} solicitação(ões) aceita(s) e colocada(s) em separação.`);
        } else if (action === 'accept') {
          onToast?.(`Pedido ${pedido} atribuído em separação.`);
        } else {
          onToast?.(`Solicitação do Pedido ${pedido} recusada.`);
        }
      } catch (err: any) {
        onToast?.(err?.message || 'Não foi possível processar a solicitação.');
      } finally {
        setResolvingPedido(null);
      }
    },
    [isAdmin, separatorRequests, onToast]
  );

  const handleOpenSeparatorsModal = useCallback((rowIdx: number | null = null) => {
    setOpenSepPicker(null);
    setTargetRowForModal(rowIdx);
    setSeparatorModalError(null);
    setNewSeparatorNumber('');
    setNewSeparatorInput('');
    setNewSeparatorEntry('');
    setNewSeparatorDeparture('');
    setEditingSeparatorOrig(null);
    setEditingSeparatorNum('');
    setEditingSeparatorName('');
    setEditingSeparatorEntry('');
    setEditingSeparatorDeparture('');
    setShowSeparatorsModal(true);
  }, []);

  const handleCreateSeparator = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || separatorBusy) return;
    const rawNum = newSeparatorNumber.trim();
    const parsedNum = rawNum ? Number.parseInt(rawNum, 10) : null;
    if (rawNum && (!Number.isFinite(parsedNum) || (parsedNum ?? 0) < 1)) {
      setSeparatorModalError('Use um número inteiro maior ou igual a 1 para a ordem da fila.');
      return;
    }
    const cleanInput = normalizeSeparatorName(newSeparatorInput);
    if (!cleanInput) {
      setSeparatorModalError('Digite o nome do separador.');
      return;
    }
    const parsedTyped = parseSeparatorQueueEntry(cleanInput);
    const formatted =
      parsedNum !== null
        ? formatSeparatorWithNumber(parsedNum, parsedTyped.displayName || cleanInput)
        : cleanInput;
    const entryTime = sanitizeSeparatorDepartureTime(newSeparatorEntry);
    const depTime = sanitizeSeparatorDepartureTime(newSeparatorDeparture);
    setSeparatorBusy(true);
    setSeparatorModalError(null);
    try {
      const res = await addSavedSeparator(formatted, depTime, entryTime);
      setSavedSeparators(res.separators);
      setSeparatorEntries(res.separatorEntries);
      setSeparatorDepartures(res.separatorDepartures);
      setNewSeparatorNumber('');
      setNewSeparatorInput('');
      setNewSeparatorEntry('');
      setNewSeparatorDeparture('');
      const shiftHint =
        entryTime && depTime
          ? ` (${entryTime}–${depTime})`
          : entryTime
          ? ` (entrada ${entryTime})`
          : depTime
          ? ` (saída fixa ${depTime})`
          : '';
      onToast?.(`Separador "${res.added}" salvo${shiftHint}!`);
    } catch (err: any) {
      setSeparatorModalError(err?.message || 'Não foi possível salvar o separador.');
    } finally {
      setSeparatorBusy(false);
    }
  };

  const handleStartEditSeparator = (rawName: string) => {
    const parsed = parseSeparatorQueueEntry(rawName);
    const key = parsed.displayName || rawName;
    setEditingSeparatorOrig(rawName);
    setEditingSeparatorNum(parsed.orderNumber !== null ? String(parsed.orderNumber) : '');
    setEditingSeparatorName(parsed.displayName);
    setEditingSeparatorEntry(separatorEntries[key] || '');
    setEditingSeparatorDeparture(separatorDepartures[key] || '');
    setSeparatorModalError(null);
  };

  const handleCancelEditSeparator = () => {
    setEditingSeparatorOrig(null);
    setEditingSeparatorNum('');
    setEditingSeparatorName('');
    setEditingSeparatorEntry('');
    setEditingSeparatorDeparture('');
  };

  const handleSaveEditSeparator = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!isAdmin || separatorBusy || !editingSeparatorOrig) return;
    const rawNum = editingSeparatorNum.trim();
    const parsedNum = rawNum ? Number.parseInt(rawNum, 10) : null;
    if (rawNum && (!Number.isFinite(parsedNum) || (parsedNum ?? 0) < 1)) {
      setSeparatorModalError('Use um número inteiro maior ou igual a 1 para a ordem da fila.');
      return;
    }
    const cleanName = normalizeSeparatorName(editingSeparatorName);
    if (!cleanName) {
      setSeparatorModalError('O nome do separador não pode ficar vazio.');
      return;
    }
    const parsedTyped = parseSeparatorQueueEntry(cleanName);
    const nextValue =
      parsedNum !== null
        ? formatSeparatorWithNumber(parsedNum, parsedTyped.displayName || cleanName)
        : cleanName;

    const origParsed = parseSeparatorQueueEntry(editingSeparatorOrig);
    const origKey = origParsed.displayName || editingSeparatorOrig;
    const nextKey = parseSeparatorQueueEntry(nextValue).displayName || nextValue;
    const cleanEntry = sanitizeSeparatorDepartureTime(editingSeparatorEntry);
    const cleanDep = sanitizeSeparatorDepartureTime(editingSeparatorDeparture);
    const stillShared =
      origKey !== nextKey &&
      savedSeparators.some(
        item =>
          item !== editingSeparatorOrig &&
          (parseSeparatorQueueEntry(item).displayName || item) === origKey
      );
    const nextEntries = { ...separatorEntries };
    if (origKey !== nextKey && origKey in nextEntries && !stillShared) {
      delete nextEntries[origKey];
    }
    if (cleanEntry) {
      nextEntries[nextKey] = cleanEntry;
    } else {
      delete nextEntries[nextKey];
    }
    const nextDepartures = { ...separatorDepartures };
    if (origKey !== nextKey && origKey in nextDepartures && !stillShared) {
      delete nextDepartures[origKey];
    }
    if (cleanDep) {
      nextDepartures[nextKey] = cleanDep;
    } else {
      delete nextDepartures[nextKey];
    }
    let nextBlocked = [...blockedSeparators];
    if (origKey !== nextKey && nextBlocked.includes(origKey) && !stillShared) {
      nextBlocked = nextBlocked.filter(k => k !== origKey);
      if (!nextBlocked.includes(nextKey)) {
        nextBlocked.push(nextKey);
      }
    }

    setSeparatorBusy(true);
    setSeparatorModalError(null);
    try {
      const updatedList = savedSeparators.map(item =>
        item === editingSeparatorOrig ? nextValue : item
      );
      const nextSaved = await replaceSavedSeparators(
        updatedList,
        nextDepartures,
        nextEntries,
        nextBlocked
      );
      setSavedSeparators(nextSaved);
      setSeparatorEntries(nextEntries);
      setSeparatorDepartures(nextDepartures);
      setBlockedSeparators(nextBlocked);
      setEditingSeparatorOrig(null);
      setEditingSeparatorNum('');
      setEditingSeparatorName('');
      setEditingSeparatorEntry('');
      setEditingSeparatorDeparture('');
      const shiftHint =
        cleanEntry && cleanDep
          ? ` (${cleanEntry}–${cleanDep})`
          : cleanEntry
          ? ` (entrada ${cleanEntry})`
          : cleanDep
          ? ` (saída ${cleanDep})`
          : '';
      onToast?.(`Separador atualizado para "${nextValue}"${shiftHint}.`);
    } catch (err: any) {
      setSeparatorModalError(err?.message || 'Não foi possível atualizar o separador.');
    } finally {
      setSeparatorBusy(false);
    }
  };

  const handleUpdateSeparatorEntry = async (rawName: string, rawTime: string) => {
    if (!isAdmin || savingEntryKey !== null || separatorBusy) return;
    const parsed = parseSeparatorQueueEntry(rawName);
    const key = parsed.displayName || normalizeSeparatorName(rawName);
    if (!key) return;
    const cleanTime = sanitizeSeparatorDepartureTime(rawTime);
    const prevTime = separatorEntries[key] || null;
    if (cleanTime === prevTime) return;

    const nextEntries = { ...separatorEntries };
    if (cleanTime) {
      nextEntries[key] = cleanTime;
    } else {
      delete nextEntries[key];
    }

    setSavingEntryKey(key);
    try {
      const saved = await saveSeparatorEntries(nextEntries);
      setSeparatorEntries(saved);
      onToast?.(
        cleanTime
          ? `Horário de entrada de "${parsed.displayName}" definido para ${cleanTime}.`
          : `Horário de entrada removido de "${parsed.displayName}".`
      );
    } catch (err: any) {
      onToast?.(err?.message || 'Não foi possível salvar o horário de entrada.');
    } finally {
      setSavingEntryKey(null);
    }
  };

  const handleUpdateSeparatorDeparture = async (rawName: string, rawTime: string) => {
    if (!isAdmin || savingDepartureKey !== null || separatorBusy) return;
    const parsed = parseSeparatorQueueEntry(rawName);
    const key = parsed.displayName || normalizeSeparatorName(rawName);
    if (!key) return;
    const cleanTime = sanitizeSeparatorDepartureTime(rawTime);
    const prevTime = separatorDepartures[key] || null;
    if (cleanTime === prevTime) return;

    const nextDepartures = { ...separatorDepartures };
    if (cleanTime) {
      nextDepartures[key] = cleanTime;
    } else {
      delete nextDepartures[key];
    }

    setSavingDepartureKey(key);
    try {
      const saved = await saveSeparatorDepartures(nextDepartures);
      setSeparatorDepartures(saved);
      onToast?.(
        cleanTime
          ? `Horário de saída fixo de "${parsed.displayName}" definido para ${cleanTime}.`
          : `Horário de saída fixo removido de "${parsed.displayName}".`
      );
    } catch (err: any) {
      onToast?.(err?.message || 'Não foi possível salvar o horário de saída.');
    } finally {
      setSavingDepartureKey(null);
    }
  };

  const handleToggleBlockSeparator = async (rawName: string) => {
    if (!isAdmin || savingBlockedKey !== null || separatorBusy) return;
    const parsed = parseSeparatorQueueEntry(rawName);
    const key = parsed.displayName || normalizeSeparatorName(rawName);
    if (!key) return;
    const currentlyBlocked = isSeparatorBlocked(rawName, blockedSeparators);
    const nextBlocked = currentlyBlocked
      ? blockedSeparators.filter(k => (parseSeparatorQueueEntry(k).displayName || normalizeSeparatorName(k)) !== key)
      : [...blockedSeparators, key];

    setSavingBlockedKey(key);
    try {
      const saved = await saveBlockedSeparators(nextBlocked);
      blockedSeparatorsRef.current = saved;
      setBlockedSeparators(saved);
      if (currentlyBlocked) {
        const assigned = runAutoQueueAssign(latestDataRef.current.rows, {
          blockedOverride: saved,
          immediate: true
        });
        onToast?.(
          assigned.assignments.length > 0
            ? `Separador "${parsed.displayName}" desbloqueado e atribuído automaticamente (${assigned.assignments.length} pedido(s)).`
            : `Separador "${parsed.displayName}" desbloqueado e liberado na fila.`
        );
      } else {
        onToast?.(`Separador "${parsed.displayName}" bloqueado e removido da fila.`);
      }
    } catch (err: any) {
      onToast?.(err?.message || 'Não foi possível alterar o bloqueio do separador.');
    } finally {
      setSavingBlockedKey(null);
    }
  };

  const handleQuickSaveSeparator = async (name: string, rowIdx: number) => {
    if (!isAdmin || separatorBusy) return;
    const clean = normalizeSeparatorName(name);
    if (!clean) return;
    setSeparatorBusy(true);
    try {
      const res = await addSavedSeparator(clean);
      setSavedSeparators(res.separators);
      setSeparatorEntries(res.separatorEntries);
      setSeparatorDepartures(res.separatorDepartures);
      handleSelectSavedSeparator(rowIdx, res.added);
      onToast?.(`Separador "${res.added}" salvo e aplicado!`);
    } catch (err: any) {
      onToast?.(err?.message || 'Não foi possível salvar o separador.');
    } finally {
      setSeparatorBusy(false);
    }
  };

  const handleDeleteSeparator = async (name: string) => {
    if (!isAdmin || removingSeparator) return;
    setRemovingSeparator(name);
    setSeparatorModalError(null);
    try {
      const next = await removeSavedSeparator(name);
      setSavedSeparators(next);
      const deletedKey = parseSeparatorQueueEntry(name).displayName || name;
      const stillExists = next.some(
        item => (parseSeparatorQueueEntry(item).displayName || item) === deletedKey
      );
      if (!stillExists) {
        setSeparatorEntries(prev => {
          if (!(deletedKey in prev)) return prev;
          const copy = { ...prev };
          delete copy[deletedKey];
          return copy;
        });
        setSeparatorDepartures(prev => {
          if (!(deletedKey in prev)) return prev;
          const copy = { ...prev };
          delete copy[deletedKey];
          return copy;
        });
        setBlockedSeparators(prev =>
          prev.includes(deletedKey) ? prev.filter(k => k !== deletedKey) : prev
        );
      }
      if (editingSeparatorOrig === name) {
        handleCancelEditSeparator();
      }
      onToast?.(`Separador "${name}" removido.`);
    } catch (err: any) {
      const msg = err?.message || 'Não foi possível remover o separador.';
      setSeparatorModalError(msg);
      onToast?.(msg);
    } finally {
      setRemovingSeparator(null);
    }
  };

  const handleUpdateSeparatorOrder = async (rawName: string, rawOrderValue: string) => {
    if (!isAdmin || savingOrderName !== null || separatorBusy) return;
    const parsed = parseSeparatorQueueEntry(rawName);
    if (!parsed.displayName) return;

    const trimmed = rawOrderValue.replace(/\D/g, '').trim();
    const currentNumStr = parsed.orderNumber !== null ? String(parsed.orderNumber) : '';
    if (trimmed === currentNumStr) {
      setDropdownOrderDrafts(prev => {
        if (!(rawName in prev)) return prev;
        const next = { ...prev };
        delete next[rawName];
        return next;
      });
      return;
    }

    const parsedNum = trimmed ? Number.parseInt(trimmed, 10) : null;
    if (trimmed && (!Number.isFinite(parsedNum) || (parsedNum ?? 0) < 1)) {
      setDropdownOrderDrafts(prev => {
        const next = { ...prev };
        delete next[rawName];
        return next;
      });
      onToast?.('Use um número inteiro maior ou igual a 1 para a ordem da fila.');
      return;
    }

    const nextValue =
      parsedNum !== null
        ? formatSeparatorWithNumber(parsedNum, parsed.displayName)
        : parsed.displayName;

    if (nextValue === rawName) {
      setDropdownOrderDrafts(prev => {
        const next = { ...prev };
        delete next[rawName];
        return next;
      });
      return;
    }

    setSavingOrderName(rawName);
    try {
      const updatedList = savedSeparators.map(item => (item === rawName ? nextValue : item));
      const nextSaved = await replaceSavedSeparators(updatedList);
      setSavedSeparators(nextSaved);
      setDropdownOrderDrafts(prev => {
        const next = { ...prev };
        delete next[rawName];
        return next;
      });
      onToast?.(
        parsedNum !== null
          ? `Ordem de "${parsed.displayName}" ajustada para ${parsedNum}º.`
          : `Numeração removida de "${parsed.displayName}".`
      );
    } catch (err: any) {
      setDropdownOrderDrafts(prev => {
        const next = { ...prev };
        delete next[rawName];
        return next;
      });
      onToast?.(err?.message || 'Não foi possível atualizar a ordem do separador.');
    } finally {
      setSavingOrderName(null);
    }
  };

  const handleCellKeyDown = (
    e: React.KeyboardEvent<HTMLInputElement>,
    rowIdx: number,
    col: 'cliente' | 'separador' | 'obs'
  ) => {
    if (col === 'separador' && e.key === 'Escape') {
      e.preventDefault();
      setOpenSepPicker(null);
      return;
    }
    if (col === 'separador' && e.key === 'Tab') {
      setOpenSepPicker(null);
      return;
    }
    if (e.key === 'Enter' || e.key === 'ArrowDown') {
      e.preventDefault();
      if (col === 'separador') setOpenSepPicker(null);
      if (col === 'cliente') {
        if (rowIdx + 1 < orderData.rows.length) {
          focusClientRow(rowIdx + 1);
        } else {
          sepInputRefs.current[0]?.focus();
        }
        return;
      }
      const targetRefs = col === 'separador' ? sepInputRefs.current : obsInputRefs.current;
      const nextInput = targetRefs[rowIdx + 1];
      if (nextInput) {
        nextInput.focus();
      } else if (col === 'separador') {
        obsInputRefs.current[0]?.focus();
      }
    } else if (e.key === 'ArrowUp') {
      e.preventDefault();
      if (col === 'separador') setOpenSepPicker(null);
      if (col === 'cliente') {
        if (rowIdx - 1 >= 0) {
          focusClientRow(rowIdx - 1);
        }
        return;
      }
      const targetRefs = col === 'separador' ? sepInputRefs.current : obsInputRefs.current;
      targetRefs[rowIdx - 1]?.focus();
    }
  };

  const loadHistory = useCallback(async (forceRefresh = false) => {
    if (!isAdmin) return;
    setHistoryLoading(true);
    try {
      const list = await fetchOrderControlHistory({ forceRefresh });
      setHistoryList(list);
    } catch (err: any) {
      onToast?.(err?.message || 'Erro ao carregar histórico.');
    } finally {
      setHistoryLoading(false);
    }
  }, [isAdmin, onToast]);

  const handleSwitchSubTab = (tab: ViewTab) => {
    setActiveSubTab(tab);
    if (tab === 'historico' && isAdmin) {
      loadHistory();
    }
  };

  const handleArchiveAndClear = async () => {
    if (!isAdmin || archiving) return;
    setArchiving(true);
    try {
      const res = await archiveAndClearCurrentOrderControl();
      dirtyRef.current = false;
      setOrderData(res.data);
      setHistoryList(res.history);
      if ('latestArchived' in res) setLatestArchived(res.latestArchived ?? null);
      if ('activeOpenHistory' in res) setActiveOpenHistory(res.activeOpenHistory ?? null);
      if (Array.isArray(res.archivedRequests)) setArchivedRequests(res.archivedRequests);
      if (Array.isArray(res.archivedShortageNotes)) setArchivedShortageNotes(res.archivedShortageNotes);
      setSeparatorRequests([]);
      setShortageNotes([]);
      setSaveState('saved');
      setConfirmArchive(false);
      onToast?.('Lista arquivada no histórico e limpa para novos lançamentos.');
    } catch (err: any) {
      onToast?.(err?.message || 'Falha ao arquivar lista.');
    } finally {
      setArchiving(false);
    }
  };

  const handleToggleCurrentSheetStatus = async () => {
    if (!isAdmin || togglingCurrentStatus) return;
    const nextStatus: OrderSheetStatus =
      orderData.status === 'aberto' ? 'concluido' : 'aberto';
    setTogglingCurrentStatus(true);
    try {
      const updated: DailyOrderControlData = {
        ...latestDataRef.current,
        status: nextStatus
      };
      setOrderData(updated);
      enqueuePatchOp({ type: 'status', status: nextStatus });
      const ops = pendingOpsRef.current;
      pendingOpsRef.current = [];
      const patch: OrderControlPatch = ops.length === 1 ? ops[0] : { type: 'batch', ops };
      await persistNow(updated, false, patch);
      onToast?.(
        nextStatus === 'aberto'
          ? 'Planilha de hoje marcada como Em aberto (seguirá disponível após 00h).'
          : 'Planilha de hoje marcada como Concluída.'
      );
    } catch (err: any) {
      onToast?.(err?.message || 'Não foi possível alterar o status da planilha.');
    } finally {
      setTogglingCurrentStatus(false);
    }
  };

  const handleToggleHistoryStatus = async (
    item: DailyOrderHistoryRecord,
    forcedStatus?: OrderSheetStatus
  ) => {
    if (!isAdmin || updatingHistoryStatusId) return;
    const nextStatus: OrderSheetStatus =
      forcedStatus || (item.status === 'aberto' ? 'concluido' : 'aberto');
    setUpdatingHistoryStatusId(item.id);
    try {
      const res = await setOrderControlHistoryStatus({
        id: item.id,
        status: nextStatus,
        fallbackRecord: item
      });
      setHistoryList(prev => {
        if (res.history.length > 0) return res.history;
        return prev.map(h => (h.id === res.item.id ? res.item : nextStatus === 'aberto' && h.status === 'aberto' ? { ...h, status: 'concluido' } : h));
      });
      setLatestArchived(res.latestArchived);
      setActiveOpenHistory(res.activeOpenHistory);
      if (editingHistoryId === item.id) {
        setHistoryEditDraft(prev => (prev ? { ...prev, status: nextStatus } : prev));
      }
      onToast?.(
        nextStatus === 'aberto'
          ? `Planilha de ${item.dateLabel} marcada como Em aberto. Ela permanecerá visível para os separadores.`
          : `Planilha de ${item.dateLabel} marcada como Concluída. A lista de hoje está liberada para o público.`
      );
    } catch (err: any) {
      onToast?.(err?.message || 'Não foi possível alterar o status da planilha arquivada.');
    } finally {
      setUpdatingHistoryStatusId(null);
    }
  };

  const requestToggleCurrentSheetStatus = () => {
    if (!isAdmin || togglingCurrentStatus) return;
    const nextStatus: OrderSheetStatus =
      orderData.status === 'aberto' ? 'concluido' : 'aberto';
    setStatusConfirm({
      kind: 'current',
      nextStatus,
      dateLabel: orderData.dateLabel
    });
  };

  const requestToggleHistoryStatus = (
    item: DailyOrderHistoryRecord,
    forcedStatus?: OrderSheetStatus
  ) => {
    if (!isAdmin || updatingHistoryStatusId) return;
    const nextStatus: OrderSheetStatus =
      forcedStatus || (item.status === 'aberto' ? 'concluido' : 'aberto');
    setStatusConfirm({
      kind: 'history',
      item,
      nextStatus
    });
  };

  const isStatusConfirmBusy =
    statusConfirm?.kind === 'current'
      ? togglingCurrentStatus
      : statusConfirm?.kind === 'history'
      ? updatingHistoryStatusId === statusConfirm.item.id
      : false;

  const handleCloseStatusConfirm = useCallback(() => {
    if (togglingCurrentStatus || updatingHistoryStatusId) return;
    setStatusConfirm(null);
  }, [togglingCurrentStatus, updatingHistoryStatusId]);

  const handleConfirmStatusChange = async () => {
    if (!statusConfirm) return;
    const target = statusConfirm;
    if (target.kind === 'current') {
      await handleToggleCurrentSheetStatus();
    } else {
      await handleToggleHistoryStatus(target.item, target.nextStatus);
    }
    setStatusConfirm(null);
  };

  const handleAdminResolveArchivedRequest = useCallback(
    async (
      item: DailyOrderHistoryRecord,
      action: 'accept' | 'reject',
      pedido?: number,
      acceptAll = false
    ) => {
      if (!isAdmin) return;
      const key = `${item.id}:${acceptAll ? 'all' : pedido ?? ''}`;
      setResolvingArchivedKey(key);
      try {
        const res = await resolveOrderSeparationRequest({
          action,
          pedido,
          historyId: item.id,
          acceptAll,
          currentData: item,
          requests: archivedRequests
        });
        setArchivedRequests(res.requests);
        if (res.historyItem) {
          const updatedItem = res.historyItem;
          setHistoryList(prev => prev.map(h => (h.id === updatedItem.id ? updatedItem : h)));
          setLatestArchived(prev => (prev?.id === updatedItem.id ? updatedItem : prev));
          setActiveOpenHistory(prev => (prev?.id === updatedItem.id ? updatedItem : prev));
          if (editingHistoryId === updatedItem.id) {
            setHistoryEditDraft(prev =>
              prev ? { ...prev, rows: updatedItem.rows.map(r => ({ ...r })) } : prev
            );
          }
        }
        if (acceptAll) {
          onToast?.(`${res.resolvedCount} solicitação(ões) da planilha arquivada aceita(s).`);
        } else if (action === 'accept') {
          onToast?.(`Pedido ${pedido} (${item.dateLabel}) confirmado como separado.`);
        } else {
          onToast?.(`Solicitação do Pedido ${pedido} (${item.dateLabel}) recusada.`);
        }
      } catch (err: any) {
        onToast?.(err?.message || 'Não foi possível processar a solicitação.');
      } finally {
        setResolvingArchivedKey(null);
      }
    },
    [isAdmin, archivedRequests, editingHistoryId, onToast]
  );

  const handleStartEditHistory = (item: DailyOrderHistoryRecord) => {
    if (!isAdmin) return;
    setConfirmDeleteHistoryId(null);
    setHistoryStatsId(prev => (prev === item.id ? null : prev));
    setExpandedHistoryId(item.id);
    setEditingHistoryId(item.id);
    setHistoryEditDraft({
      dateKey: item.dateKey || getSaoPauloDateKey(),
      dateLabel: item.dateLabel || formatPtBrDateFromKey(item.dateKey || getSaoPauloDateKey()),
      status: item.status === 'aberto' ? 'aberto' : 'concluido',
      notaAnterior: item.notaAnterior || '',
      rows: item.rows.map(r => ({
        pedido: r.pedido,
        cliente: r.cliente || '',
        separador: r.separador || '',
        obs: r.obs || '',
        prioridade: Boolean(r.prioridade),
        separado: Boolean(r.separado),
        digitando: Boolean(r.digitando)
      }))
    });
    setHistoryEditShowAll(false);
    setHistoryExtraVisibleRows([]);
    setFocusedHistoryClientIdx(null);
  };

  const handleCancelEditHistory = () => {
    setEditingHistoryId(null);
    setHistoryEditDraft(null);
    setHistoryEditShowAll(false);
    setHistoryExtraVisibleRows([]);
    setFocusedHistoryClientIdx(null);
  };

  const handleHistoryDraftFieldChange = (
    rowIndex: number,
    field: 'cliente' | 'separador' | 'obs',
    value: string
  ) => {
    const maxLen = field === 'cliente' ? 140 : field === 'separador' ? 80 : 120;
    const upper = value.toUpperCase().slice(0, maxLen);
    setHistoryEditDraft(prev => {
      if (!prev) return prev;
      const nextRows = [...prev.rows];
      const shouldResetSeparado = field === 'separador' && !upper.trim();
      nextRows[rowIndex] = {
        ...nextRows[rowIndex],
        [field]: upper,
        ...(shouldResetSeparado ? { separado: false } : {})
      };
      return {
        ...prev,
        rows: nextRows
      };
    });
  };

  const handleHistoryDraftPriorityToggle = (rowIndex: number, checked: boolean) => {
    setHistoryEditDraft(prev => {
      if (!prev) return prev;
      const nextRows = [...prev.rows];
      nextRows[rowIndex] = {
        ...nextRows[rowIndex],
        prioridade: checked
      };
      return {
        ...prev,
        rows: nextRows
      };
    });
  };

  const handleHistoryDraftSeparadoToggle = (rowIndex: number, checked: boolean) => {
    setHistoryEditDraft(prev => {
      if (!prev) return prev;
      const nextRows = [...prev.rows];
      const targetRow = nextRows[rowIndex];
      if (!targetRow) return prev;
      if (checked && !targetRow.cliente.trim() && !targetRow.separador.trim()) {
        return prev;
      }
      nextRows[rowIndex] = {
        ...targetRow,
        separado: checked
      };
      return {
        ...prev,
        rows: nextRows
      };
    });
  };

  const handleHistoryDraftClearRow = (rowIndex: number) => {
    setHistoryEditDraft(prev => {
      if (!prev) return prev;
      const nextRows = [...prev.rows];
      nextRows[rowIndex] = {
        pedido: nextRows[rowIndex].pedido,
        cliente: '',
        separador: '',
        obs: '',
        prioridade: false,
        separado: false,
        digitando: false
      };
      return {
        ...prev,
        rows: nextRows
      };
    });
  };

  const handleAddHistoryDraftRow = () => {
    if (!historyEditDraft) return;
    const nextEmptyIdx = historyEditDraft.rows.findIndex(
      (r, idx) =>
        !historyExtraVisibleRows.includes(idx) &&
        r.cliente.trim() === '' &&
        r.separador.trim() === '' &&
        String(r.obs ?? '').trim() === ''
    );
    if (nextEmptyIdx === -1) {
      onToast?.('Todas as 60 linhas já estão preenchidas ou visíveis.');
      return;
    }
    setHistoryExtraVisibleRows(prev => [...prev, nextEmptyIdx]);
  };

  const handleSaveHistoryEdit = async (item: DailyOrderHistoryRecord) => {
    if (!isAdmin || !historyEditDraft || historyEditSaving) return;
    setHistoryEditSaving(true);
    try {
      const res = await updateOrderControlHistoryItem({
        id: item.id,
        dateKey: historyEditDraft.dateKey,
        dateLabel: historyEditDraft.dateLabel,
        status: historyEditDraft.status,
        notaAnterior: historyEditDraft.notaAnterior,
        rows: historyEditDraft.rows,
        fallbackRecord: item
      });
      setHistoryList(res.history);
      if ('latestArchived' in res && res.latestArchived !== undefined) {
        setLatestArchived(res.latestArchived);
      }
      if ('activeOpenHistory' in res && res.activeOpenHistory !== undefined) {
        setActiveOpenHistory(res.activeOpenHistory);
      }
      if (Array.isArray(res.archivedRequests)) {
        setArchivedRequests(res.archivedRequests);
      }
      if (Array.isArray(res.archivedShortageNotes)) {
        setArchivedShortageNotes(res.archivedShortageNotes);
      }
      setExpandedHistoryId(res.item.id);
      handleCancelEditHistory();
      onToast?.('Lista arquivada atualizada com sucesso.');
    } catch (err: any) {
      onToast?.(err?.message || 'Erro ao salvar alterações do histórico.');
    } finally {
      setHistoryEditSaving(false);
    }
  };

  const handleDeleteHistory = async (id: string) => {
    if (!isAdmin) return;
    try {
      await deleteOrderControlHistoryItem(id);
      setHistoryList(prev => prev.filter(item => item.id !== id));
      setConfirmDeleteHistoryId(null);
      if (editingHistoryId === id) {
        handleCancelEditHistory();
      }
      if (activeOpenHistory?.id === id || latestArchived?.id === id) {
        void loadCurrent(true, true);
      }
      onToast?.('Registro removido do histórico.');
    } catch (err: any) {
      onToast?.(err?.message || 'Erro ao remover registro.');
    }
  };

  const handleCopyPublicLink = async () => {
    try {
      if (navigator.clipboard) {
        await navigator.clipboard.writeText(publicUrl);
      } else {
        const el = document.createElement('textarea');
        el.value = publicUrl;
        document.body.appendChild(el);
        el.select();
        document.execCommand('copy');
        el.remove();
      }
      setCopiedLink(true);
      onToast?.('Link da lista copiado!');
      setTimeout(() => setCopiedLink(false), 1800);
    } catch {
      onToast?.('Não foi possível copiar o link.');
    }
  };

  const separatorColorMap = useMemo(() => {
    const map = new Map<string, SeparatorColorStyle>();
    const ordered = Array.from(
      new Set(savedSeparators.map(s => normalizeSeparatorName(s)).filter(Boolean))
    ).sort(compareSeparatorsByQueueOrder);
    ordered.forEach((name, idx) => {
      map.set(name, SEPARATOR_COLOR_PALETTE[idx % SEPARATOR_COLOR_PALETTE.length]);
    });
    return map;
  }, [savedSeparators]);

  const getSeparatorColor = useCallback(
    (rawName: string): SeparatorColorStyle | null => {
      const normalized = normalizeSeparatorName(rawName);
      if (!normalized) return null;
      return separatorColorMap.get(normalized) || SEPARATOR_COLOR_PALETTE[hashSeparatorIndex(normalized)];
    },
    [separatorColorMap]
  );

  const clientDuplicateSeqs = useMemo(
    () => computeDuplicateClientSequences(displayedOrderData.rows),
    [displayedOrderData.rows]
  );

  const printSheet = (target: DailyOrderControlData) => {
    const printDupSeqs = computeDuplicateClientSequences(target.rows);
    const rowsHtml = target.rows
      .map(
        (r, idx) => {
          const sepColor = getSeparatorColor(r.separador);
          const dupSeq = printDupSeqs[idx] || 0;
          const isSeparado = Boolean((r.cliente.trim() || r.separador.trim()) && r.separado);
          const isInSep = Boolean(r.separador.trim() && !r.separado);
          return `
          <tr class="${idx % 2 === 0 ? 'zebra' : ''}${r.prioridade ? ' prio' : ''}">
            <td class="col-num">${r.pedido}</td>
            <td class="col-cli">${escapeHtml(formatClienteDisplay(r.cliente, MAX_CLIENTE_DISPLAY_LENGTH, dupSeq))}</td>
            <td class="col-sep"${sepColor ? ` style="color:${sepColor.printHex}"` : ''}>${isSeparado ? '<span class="st-dot st-ok">✓</span>' : isInSep ? '<span class="st-dot st-proc">…</span>' : ''}${escapeHtml(r.separador)}</td>
            <td class="col-obs">
              <div class="obs-wrap">
                <span class="obs-text">${escapeHtml(r.obs || '')}</span>
                <span class="sep-box${isSeparado ? ' checked' : ''}">${isSeparado ? '✓' : ''}</span>
                <span class="prio-box${r.prioridade ? ' checked' : ''}">${r.prioridade ? '✓' : ''}</span>
              </div>
            </td>
          </tr>`;
        }
      )
      .join('');

    const html = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>Controle de Pedidos - ${escapeHtml(target.dateLabel)}</title>
  <style>
    @page { size: portrait; margin: 6mm; }
    * { box-sizing: border-box; margin: 0; padding: 0; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    body { font-family: Arial, Helvetica, sans-serif; color: #000; background: #fff; }
    .sheet-head {
      border: 2px solid #000;
      display: grid;
      grid-template-columns: 1fr auto 1fr;
      align-items: center;
      padding: 6px 10px;
      margin-bottom: 4px;
    }
    .head-note { font-size: 11px; font-weight: 700; text-transform: uppercase; }
    .head-title { font-size: 16px; font-weight: 900; letter-spacing: 0.04em; text-align: center; }
    .head-date { font-size: 12px; font-weight: 900; text-align: right; font-variant-numeric: tabular-nums; }
    table { width: 100%; border-collapse: collapse; border: 2px solid #000; table-layout: fixed; }
    th {
      border: 1px solid #000;
      border-bottom: 2px solid #000;
      background: #fff;
      font-size: 10px;
      font-weight: 900;
      padding: 4px 6px;
      text-align: left;
    }
    th.col-num { width: 48px; text-align: center; }
    th.col-sep { width: 22%; }
    th.col-obs { width: 24%; }
    td {
      border: 1px solid #000;
      height: 15.2px;
      font-size: 10px;
      padding: 0 6px;
      white-space: nowrap;
      overflow: hidden;
      text-overflow: ellipsis;
      text-transform: uppercase;
    }
    tr.zebra td { background: #dcdcdc; }
    tr.prio td.col-cli { color: #dc2626 !important; font-weight: 900; }
    tr.prio td.col-num { color: #dc2626 !important; }
    td.col-num { text-align: center; font-weight: 800; font-variant-numeric: tabular-nums; }
    td.col-cli { font-weight: 700; }
    td.col-sep { font-weight: 600; }
    td.col-obs { font-weight: 500; padding-right: 3px; }
    .obs-wrap { display: flex; align-items: center; justify-content: space-between; gap: 4px; width: 100%; }
    .obs-text { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .st-dot { display: inline-flex; align-items: center; justify-content: center; width: 10px; height: 10px; border-radius: 999px; font-size: 7px; font-weight: 900; color: #fff; margin-right: 3px; vertical-align: middle; }
    .st-dot.st-ok { background: #10b981; }
    .st-dot.st-proc { background: #f59e0b; }
    .sep-box { display: inline-flex; align-items: center; justify-content: center; width: 10px; height: 10px; border: 1px solid #059669; flex-shrink: 0; font-size: 8px; line-height: 1; font-weight: 900; }
    .sep-box.checked { background: #059669; border-color: #059669; color: #fff; }
    .prio-box { display: inline-flex; align-items: center; justify-content: center; width: 10px; height: 10px; border: 1px solid #333; flex-shrink: 0; font-size: 8px; line-height: 1; font-weight: 900; }
    .prio-box.checked { background: #dc2626; border-color: #dc2626; color: #fff; }
  </style>
</head>
<body>
  <div class="sheet-head">
    <div class="head-note">${escapeHtml(target.notaAnterior || '')}</div>
    <div class="head-title">CONTROLE DE PEDIDOS</div>
    <div class="head-date">${escapeHtml(target.dateLabel)}</div>
  </div>
  <table>
    <thead>
      <tr>
        <th class="col-num">PEDIDO</th>
        <th>CLIENTE:</th>
        <th class="col-sep">SEPARADOR:</th>
        <th class="col-obs">OBS:</th>
      </tr>
    </thead>
    <tbody>
      ${rowsHtml}
    </tbody>
  </table>
</body>
</html>`;

    try {
      const iframeId = 'controle-pedidos-60-print-frame';
      let frame = document.getElementById(iframeId) as HTMLIFrameElement | null;
      if (!frame) {
        frame = document.createElement('iframe');
        frame.id = iframeId;
        frame.style.position = 'fixed';
        frame.style.left = '-9999px';
        frame.style.top = '-9999px';
        frame.style.width = '0px';
        frame.style.height = '0px';
        frame.style.border = '0';
        document.body.appendChild(frame);
      }
      const doc = frame.contentWindow?.document || frame.contentDocument;
      if (!doc || !frame.contentWindow) {
        window.print();
        return;
      }
      doc.open();
      doc.write(html);
      doc.close();
      setTimeout(() => {
        frame?.contentWindow?.focus();
        frame?.contentWindow?.print();
      }, 220);
    } catch {
      window.print();
    }
  };

  const filledCount = useMemo(
    () => countFilledDailyOrderRows(displayedOrderData.rows),
    [displayedOrderData.rows]
  );
  const withSeparatorCount = useMemo(
    () => displayedOrderData.rows.filter(r => r.separador.trim() !== '').length,
    [displayedOrderData.rows]
  );

  const orderStats = useMemo(
    () => computeOrderRowsStats(displayedOrderData.rows),
    [displayedOrderData.rows]
  );

  const filteredStatsBySeparator = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    if (!q) return orderStats.bySeparator;
    return orderStats.bySeparator.filter(item => item.name.toLowerCase().includes(q));
  }, [orderStats.bySeparator, searchTerm]);

  const pendingRequests = useMemo(() => {
    return displayedRequests
      .filter(reqItem => {
        if (reqItem.status !== 'pendente') return false;
        const row = displayedOrderData.rows[reqItem.pedido - 1];
        return Boolean(row && row.cliente.trim() && !row.separador.trim());
      })
      .sort((a, b) => a.pedido - b.pedido);
  }, [displayedRequests, displayedOrderData.rows]);

  const pendingRequestByPedido = useMemo(() => {
    const map = new Map<number, OrderSeparatorRequest>();
    for (const item of pendingRequests) {
      map.set(item.pedido, item);
    }
    return map;
  }, [pendingRequests]);

  const preSeparatorQueueData = useMemo(
    () =>
      computePreSeparatorQueue(displayedOrderData.rows, savedSeparators, pendingRequests, {
        separatorEntries,
        separatorDepartures,
        blockedSeparators,
        nowMinutes: nowSaoPauloMinutes
      }),
    [
      displayedOrderData.rows,
      savedSeparators,
      pendingRequests,
      separatorEntries,
      separatorDepartures,
      blockedSeparators,
      nowSaoPauloMinutes
    ]
  );

  const preSeparatorQueueByRowIndex = useMemo(() => {
    const map = new Map<number, (typeof preSeparatorQueueData.queueEntries)[number]>();
    for (const entry of preSeparatorQueueData.queueEntries) {
      map.set(entry.rowIndex, entry);
    }
    return map;
  }, [preSeparatorQueueData.queueEntries]);

  const archivedPendingByHistoryId = useMemo(() => {
    const map = new Map<string, OrderSeparatorRequest[]>();
    const historyLookup = new Map<string, DailyOrderHistoryRecord>();
    for (const h of historyList) historyLookup.set(h.id, h);
    if (latestArchived) historyLookup.set(latestArchived.id, latestArchived);
    if (activeOpenHistory) historyLookup.set(activeOpenHistory.id, activeOpenHistory);

    for (const reqItem of archivedRequests) {
      if (reqItem.status !== 'pendente') continue;
      const targetId =
        reqItem.historyId || activeOpenHistory?.id || latestArchived?.id || '';
      if (!targetId) continue;
      const h = historyLookup.get(targetId);
      if (h) {
        const row = h.rows[reqItem.pedido - 1];
        if (!row || !row.cliente.trim() || row.separador.trim()) continue;
      }
      const list = map.get(targetId) || [];
      list.push(reqItem);
      map.set(targetId, list);
    }
    for (const list of map.values()) {
      list.sort((a, b) => a.pedido - b.pedido);
    }
    return map;
  }, [archivedRequests, historyList, latestArchived, activeOpenHistory]);

  const archivedPendingTotal = useMemo(() => {
    let total = 0;
    for (const list of archivedPendingByHistoryId.values()) total += list.length;
    return total;
  }, [archivedPendingByHistoryId]);

  const archivedShortageNoteByHistoryPedido = useMemo(() => {
    const map = new Map<string, OrderShortageNote>();
    for (const note of archivedShortageNotes) {
      if (!note.note.trim()) continue;
      const targetId =
        note.historyId || activeOpenHistory?.id || latestArchived?.id || '';
      if (!targetId) continue;
      map.set(`${targetId}:${note.pedido}`, note);
    }
    return map;
  }, [archivedShortageNotes, activeOpenHistory, latestArchived]);

  const shortageNoteByPedido = useMemo(() => {
    const map = new Map<number, OrderShortageNote>();
    for (const note of displayedShortageNotes) {
      const row = displayedOrderData.rows[note.pedido - 1];
      if (row && row.cliente.trim() && note.note.trim()) {
        map.set(note.pedido, note);
      }
    }
    return map;
  }, [displayedShortageNotes, displayedOrderData.rows]);

  const activeShortageNote = useMemo(() => {
    if (!shortageModalRow) return null;
    if (shortageModalRow.historyId) {
      return (
        archivedShortageNoteByHistoryPedido.get(
          `${shortageModalRow.historyId}:${shortageModalRow.pedido}`
        ) || null
      );
    }
    return shortageNoteByPedido.get(shortageModalRow.pedido) || null;
  }, [shortageModalRow, shortageNoteByPedido, archivedShortageNoteByHistoryPedido]);

  const handleOpenShortageModal = useCallback(
    (pedido: number, cliente: string, opts?: { historyId?: string; dateKey?: string }) => {
      const cleanCliente = String(cliente ?? '').trim();
      if (!cleanCliente) return;
      const existing = opts?.historyId
        ? archivedShortageNoteByHistoryPedido.get(`${opts.historyId}:${pedido}`)
        : shortageNoteByPedido.get(pedido);
      setShortageModalRow({
        pedido,
        cliente: cleanCliente,
        ...(opts?.historyId ? { historyId: opts.historyId } : {}),
        ...(opts?.dateKey ? { dateKey: opts.dateKey } : {})
      });
      setShortageNoteDraft(
        existing ? existing.note.slice(0, ORDER_SHORTAGE_NOTE_MAX_LENGTH) : ''
      );
      setShortageNoteError(null);
      setConfirmDeleteNote(false);
    },
    [shortageNoteByPedido, archivedShortageNoteByHistoryPedido]
  );

  const handleCloseShortageModal = useCallback(() => {
    if (shortageNoteSaving || shortageNoteDeleting) return;
    setShortageModalRow(null);
    setShortageNoteError(null);
    setConfirmDeleteNote(false);
  }, [shortageNoteSaving, shortageNoteDeleting]);

  const handleSubmitShortageNote = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!shortageModalRow || shortageNoteSaving || isAdmin) return;
    const trimmed = shortageNoteDraft.trim().slice(0, ORDER_SHORTAGE_NOTE_MAX_LENGTH);
    if (!trimmed) {
      setShortageNoteError('Digite a observação de falta de itens antes de confirmar.');
      return;
    }
    const targetSheet = displayedDataRef.current;
    const targetHistoryId = displayedHistoryIdRef.current;
    setShortageNoteSaving(true);
    setShortageNoteError(null);
    try {
      const res = await saveOrderShortageNote({
        dateKey: targetSheet.dateKey,
        ...(targetHistoryId ? { historyId: targetHistoryId } : {}),
        pedido: shortageModalRow.pedido,
        cliente: shortageModalRow.cliente,
        note: trimmed
      });
      if (targetHistoryId) {
        setArchivedShortageNotes(res.shortageNotes);
      } else {
        setShortageNotes(res.shortageNotes);
      }
      setShortageModalRow(null);
      onToast?.(`Observação do Pedido #${shortageModalRow.pedido} enviada!`);
    } catch (err: any) {
      setShortageNoteError(err?.message || 'Não foi possível enviar a observação.');
    } finally {
      setShortageNoteSaving(false);
    }
  };

  const handleDeleteShortageNote = async () => {
    if (!isAdmin || !shortageModalRow || shortageNoteDeleting) return;
    setShortageNoteDeleting(true);
    setShortageNoteError(null);
    try {
      const res = await deleteOrderShortageNote({
        dateKey: shortageModalRow.dateKey || latestDataRef.current.dateKey,
        ...(shortageModalRow.historyId ? { historyId: shortageModalRow.historyId } : {}),
        pedido: shortageModalRow.pedido
      });
      if (shortageModalRow.historyId) {
        setArchivedShortageNotes(res.shortageNotes);
      } else {
        setShortageNotes(res.shortageNotes);
      }
      setConfirmDeleteNote(false);
      setShortageModalRow(null);
      onToast?.(`Observação do Pedido #${shortageModalRow.pedido} removida.`);
    } catch (err: any) {
      setShortageNoteError(err?.message || 'Não foi possível remover a observação.');
    } finally {
      setShortageNoteDeleting(false);
    }
  };

  useEffect(() => {
    if (!shortageModalRow) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleCloseShortageModal();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [shortageModalRow, handleCloseShortageModal]);

  useEffect(() => {
    if (!statusConfirm) return;
    const onKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        handleCloseStatusConfirm();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [statusConfirm, handleCloseStatusConfirm]);

  const activePickerValue = useMemo(() => {
    if (!openSepPicker) return '';
    return normalizeSeparatorName(displayedOrderData.rows[openSepPicker.index]?.separador ?? '');
  }, [openSepPicker, displayedOrderData.rows]);

  const activePickerPendingRequest = useMemo(() => {
    if (!openSepPicker) return null;
    const pedido = displayedOrderData.rows[openSepPicker.index]?.pedido;
    if (!pedido) return null;
    return pendingRequestByPedido.get(pedido) || null;
  }, [openSepPicker, displayedOrderData.rows, pendingRequestByPedido]);

  const pickerOptions = useMemo(() => {
    if (!openSepPicker) return [];
    const base = isAdmin
      ? savedSeparators
      : savedSeparators.filter(s => !isSeparatorBlocked(s, blockedSeparators));
    if (!sepFilterActive || !activePickerValue) return base;
    return base.filter(s => s.includes(activePickerValue));
  }, [openSepPicker, isAdmin, sepFilterActive, activePickerValue, savedSeparators, blockedSeparators]);

  const canQuickSaveTyped = useMemo(() => {
    if (!isAdmin || !openSepPicker || !activePickerValue) return false;
    return !savedSeparators.includes(activePickerValue);
  }, [isAdmin, openSepPicker, activePickerValue, savedSeparators]);

  const filteredRows = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return displayedOrderData.rows
      .map((row, index) => ({ row, index }))
      .filter(({ row }) => {
        const pendingReq = pendingRequestByPedido.get(row.pedido);
        if (rowFilter === 'filled') {
          if (!row.cliente.trim() && !row.separador.trim() && !String(row.obs ?? '').trim()) {
            return false;
          }
        } else if (rowFilter === 'pending_sep') {
          if (!row.cliente.trim() || row.separador.trim()) return false;
        } else if (rowFilter === 'solicitacoes') {
          if (!pendingReq) return false;
        }
        if (!q) return true;
        return (
          String(row.pedido).includes(q) ||
          row.cliente.toLowerCase().includes(q) ||
          row.separador.toLowerCase().includes(q) ||
          (pendingReq ? pendingReq.separador.toLowerCase().includes(q) : false) ||
          String(row.obs ?? '').toLowerCase().includes(q)
        );
      });
  }, [displayedOrderData.rows, rowFilter, searchTerm, pendingRequestByPedido]);

  const smartSearchEnabled = Boolean(isAdmin && smartClientSearch);

  const smartSearchResults = useMemo<SearchResultItem[]>(() => {
    if (!smartSearchEnabled || !smartClientSearch) return [];
    const qTrim = searchTerm.trim();
    if (!qTrim) return [];
    const out: SearchResultItem[] = [];
    if (Array.isArray(smartClientSearch.products)) {
      smartClientSearch.products.forEach(r => {
        const x = scoreRow(r, 'produtos', qTrim);
        if (x) out.push(x);
      });
    }
    smartClientSearch.clients.forEach(r => {
      const x = scoreRow(r, 'clientes', qTrim);
      if (x) out.push(x);
    });
    return out.sort((a, b) => b.score - a.score);
  }, [smartSearchEnabled, smartClientSearch, searchTerm]);

  const handleOpenSmartSearchItem = useCallback(
    (item: SearchResultItem) => {
      if (!smartClientSearch) return;
      if (item.category === 'clientes') {
        smartClientSearch.onPrintClient(item);
      } else {
        onToast?.(
          'Produto selecionado: ' +
            getName(item, smartClientSearch.prodHeaders, smartClientSearch.clientHeaders)
        );
      }
    },
    [smartClientSearch, onToast]
  );

  const handleSmartSearchKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (!smartSearchEnabled || !smartClientSearch) return;
    const recentList = smartClientSearch.recentClients;
    const showingRecent = !searchTerm.trim() && smartDropdownOpen && recentList.length > 0;
    const top = smartSearchResults.slice(0, 6);
    const listLen = showingRecent ? recentList.length : top.length;

    if (e.key === 'ArrowDown' && listLen) {
      e.preventDefault();
      setSmartDropdownOpen(true);
      setSmartFocusedIndex(prev => (prev + 1) % listLen);
    } else if (e.key === 'ArrowUp' && listLen) {
      e.preventDefault();
      setSmartDropdownOpen(true);
      setSmartFocusedIndex(prev => (prev <= 0 ? listLen - 1 : prev - 1));
    } else if (e.key === 'Escape') {
      setSmartDropdownOpen(false);
    } else if (e.key === 'Enter' && (smartDropdownOpen || searchTerm.trim())) {
      if (showingRecent) {
        e.preventDefault();
        const picked = recentList[smartFocusedIndex >= 0 ? smartFocusedIndex : 0];
        if (picked) {
          const liveRecord =
            smartClientSearch.clients.find(
              c =>
                (picked.record._docId && String(c._docId) === String(picked.record._docId)) ||
                (picked.code && getClientCode(c, smartClientSearch.clientHeaders) === picked.code)
            ) || picked.record;
          setSmartDropdownOpen(false);
          smartClientSearch.onPrintClient({ record: liveRecord });
        }
        return;
      }

      const digits = searchTerm.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
      const exact = smartClientSearch.clients.find(r => {
        const code = getClientCode(r, smartClientSearch.clientHeaders)
          .toLowerCase()
          .replace(/[^a-z0-9]/g, '');
        const cnpj = (r['CNPJ'] || '')
          .toString()
          .toLowerCase()
          .replace(/[^a-z0-9]/g, '');
        return digits && (digits === code || digits === cnpj);
      });

      if (exact) {
        e.preventDefault();
        setSmartDropdownOpen(false);
        smartClientSearch.onPrintClient({ record: exact });
        return;
      }

      if (smartFocusedIndex >= 0 && top[smartFocusedIndex]) {
        e.preventDefault();
        setSmartDropdownOpen(false);
        handleOpenSmartSearchItem(top[smartFocusedIndex]);
      } else if (top[0] && smartDropdownOpen) {
        e.preventDefault();
        setSmartDropdownOpen(false);
        handleOpenSmartSearchItem(top[0]);
      }
    }
  };

  const filteredHistory = useMemo(() => {
    const q = historySearch.trim().toLowerCase();
    if (!q) return historyList;
    return historyList.filter(item => {
      if (item.dateLabel.toLowerCase().includes(q) || item.dateKey.includes(q)) return true;
      if (item.notaAnterior.toLowerCase().includes(q)) return true;
      return item.rows.some(
        r =>
          r.cliente.toLowerCase().includes(q) ||
          r.separador.toLowerCase().includes(q) ||
          String(r.obs ?? '').toLowerCase().includes(q)
      );
    });
  }, [historyList, historySearch]);

  const updatedTimeLabel = useMemo(() => {
    if (!displayedOrderData.updatedAt) return '';
    try {
      return new Date(displayedOrderData.updatedAt).toLocaleTimeString('pt-BR', {
        hour: '2-digit',
        minute: '2-digit'
      });
    } catch {
      return '';
    }
  }, [displayedOrderData.updatedAt]);

  const isDark = theme === 'dark';

  return (
    <div
      className={`min-h-screen w-full transition-colors overflow-x-clip ${
        isPublicRoute
          ? 'bg-slate-50 dark:bg-slate-950 text-slate-900 dark:text-slate-100'
          : ''
      }`}
    >
      {/* Public Standalone Header (shown only when needed; hidden for non-admin to keep the sheet clean) */}
      {isAdmin && isPublicRoute && !isLoggedIn && (
        <header className="sticky top-0 z-30 bg-white/95 dark:bg-slate-900/95 backdrop-blur border-b border-slate-200 dark:border-slate-800">
          <div className="w-full max-w-6xl mx-auto px-3 sm:px-6 h-14 flex items-center justify-between gap-4">
            <div className="flex items-center gap-2.5 min-w-0">
              <div className="w-8 h-8 rounded-xl bg-blue-600 text-white flex items-center justify-center font-black text-xs shadow-sm shrink-0">
                SF
              </div>
              <span className="text-sm font-bold tracking-tight text-slate-900 dark:text-slate-100 whitespace-nowrap truncate">
                Controle de Pedidos
              </span>
            </div>

            <div className="flex items-center gap-2 shrink-0">
              <button
                type="button"
                onClick={onToggleTheme}
                title={isDark ? 'Modo claro' : 'Modo noturno'}
                aria-label={isDark ? 'Alternar para modo claro' : 'Alternar para modo noturno'}
                className="h-9 w-9 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-amber-400 hover:bg-slate-50 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                {isDark ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
              </button>

              {onGoToLogin && (
                <button
                  type="button"
                  onClick={onGoToLogin}
                  className="h-9 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer"
                >
                  <LogIn className="w-3.5 h-3.5" />
                  <span>Entrar</span>
                </button>
              )}
            </div>
          </div>
        </header>
      )}

      <div
        className={
          isAdmin
            ? 'w-full max-w-none px-2 py-2 sm:px-2.5 sm:py-2 flex flex-col md:flex-row md:items-start gap-2'
            : 'w-full max-w-[1180px] mx-auto px-2.5 sm:px-6 py-3 sm:py-6 space-y-3 sm:space-y-4'
        }
      >
        {/* Top Control Panel (Admin: slim left tower menu | Public: original top bar) */}
        {isAdmin ? (
          <aside
            aria-label="Menu de controles e atalhos"
            className={`w-full md:w-[20%] md:min-w-[200px] md:max-w-[290px] shrink-0 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-2.5 space-y-2.5 md:sticky ${
              isPublicRoute && !isLoggedIn
                ? 'md:top-[64px]'
                : isPublicRoute && isLoggedIn
                ? 'md:top-2'
                : 'md:top-[72px]'
            } ${smartDropdownOpen ? 'z-50' : 'z-20'}`}
          >
            {/* Header: Back + Status dot + Title & Metadata */}
            <div className="space-y-1.5">
              <div className="flex items-center justify-between gap-1.5">
                {onBack ? (
                  <button
                    type="button"
                    onClick={onBack}
                    title="Voltar"
                    className="h-7 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap shrink-0 transition cursor-pointer"
                  >
                    <ArrowLeft className="w-3 h-3" />
                    <span>Voltar</span>
                  </button>
                ) : (
                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-400">
                    ADM
                  </span>
                )}

                <span
                  title={
                    saveState === 'saving'
                      ? 'Salvando alterações...'
                      : saveState === 'dirty'
                      ? 'Alterações não salvas...'
                      : saveState === 'error'
                      ? 'Falha ao salvar'
                      : updatedTimeLabel
                      ? `Salvo às ${updatedTimeLabel}`
                      : 'Sincronizado'
                  }
                  className="inline-flex items-center gap-1 text-[9.5px] font-semibold text-slate-500 dark:text-slate-400 whitespace-nowrap"
                >
                  <span
                    className={`w-2 h-2 rounded-full shrink-0 ${
                      saveState === 'saving'
                        ? 'bg-blue-500 animate-pulse'
                        : saveState === 'dirty'
                        ? 'bg-amber-500'
                        : saveState === 'error'
                        ? 'bg-rose-500'
                        : 'bg-emerald-500'
                    }`}
                  />
                  <span className="font-['JetBrains_Mono',monospace] tabular-nums">
                    {saveState === 'saving'
                      ? '...'
                      : saveState === 'dirty'
                      ? 'pend.'
                      : saveState === 'error'
                      ? 'erro'
                      : updatedTimeLabel || 'ok'}
                  </span>
                </span>
              </div>

              <div className="flex items-center gap-1.5 min-w-0">
                <div className="w-7 h-7 rounded-lg bg-blue-50 dark:bg-blue-950/60 border border-blue-200/80 dark:border-blue-800 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                  <ClipboardList className="w-3.5 h-3.5" />
                </div>
                <div className="min-w-0">
                  <h1 className="text-xs font-extrabold tracking-tight text-slate-900 dark:text-white font-['Plus_Jakarta_Sans',sans-serif] leading-tight truncate">
                    Controle de Pedidos
                  </h1>
                  <div className="text-[10px] text-slate-500 dark:text-slate-400 font-['JetBrains_Mono',monospace] tabular-nums leading-tight truncate">
                    {orderData.dateLabel}
                  </div>
                </div>
              </div>

              <div className="flex items-center justify-between gap-1 px-1.5 py-1 rounded-lg bg-slate-50 dark:bg-slate-800/60 border border-slate-100 dark:border-slate-800 text-[9.5px] font-['JetBrains_Mono',monospace] tabular-nums text-slate-600 dark:text-slate-300">
                <span title="Linhas preenchidas">{filledCount}/60</span>
                <span aria-hidden="true" className="text-slate-300 dark:text-slate-600">·</span>
                <span title="Pedidos com separador">{withSeparatorCount} sep.</span>
              </div>
            </div>

            {/* Active Alert Shortcuts */}
            {(activeOpenHistory || pendingRequests.length > 0 || archivedPendingTotal > 0) && (
              <div className="flex flex-col gap-1 pt-1.5 border-t border-slate-100 dark:border-slate-800">
                {activeOpenHistory && (
                  <button
                    type="button"
                    onClick={() => {
                      handleSwitchSubTab('historico');
                      setExpandedHistoryId(activeOpenHistory.id);
                    }}
                    title={`Planilha de ${activeOpenHistory.dateLabel} está Em aberto para os separadores`}
                    className="w-full h-7 px-2 rounded-lg bg-amber-100 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 text-[10px] font-bold inline-flex items-center gap-1.5 whitespace-nowrap hover:bg-amber-200/80 dark:hover:bg-amber-900/60 transition cursor-pointer"
                  >
                    <History className="w-3 h-3 shrink-0" />
                    <span className="truncate">{activeOpenHistory.dateLabel} aberta</span>
                  </button>
                )}
                {(pendingRequests.length > 0 || archivedPendingTotal > 0) && (
                  <button
                    type="button"
                    onClick={() => {
                      if (pendingRequests.length > 0) {
                        setActiveSubTab('lista');
                        setRowFilter('solicitacoes');
                      } else {
                        handleSwitchSubTab('historico');
                        const firstId = Array.from(archivedPendingByHistoryId.keys())[0];
                        if (firstId) setExpandedHistoryId(firstId);
                      }
                    }}
                    title="Ver solicitações de separação pendentes"
                    className="w-full h-7 px-2 rounded-lg bg-amber-100 dark:bg-amber-950/60 border border-amber-300 dark:border-amber-700 text-amber-800 dark:text-amber-300 text-[10px] font-bold inline-flex items-center gap-1.5 whitespace-nowrap hover:bg-amber-200/80 dark:hover:bg-amber-900/60 transition cursor-pointer"
                  >
                    <Clock className="w-3 h-3 shrink-0" />
                    <span className="tabular-nums truncate">
                      {pendingRequests.length + archivedPendingTotal} pend.
                    </span>
                  </button>
                )}
              </div>
            )}

            {/* View Switcher (Planilha / Histórico) */}
            <div className="pt-1.5 border-t border-slate-100 dark:border-slate-800 space-y-1">
              <div className="px-1 text-[9px] font-extrabold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                Visualizar
              </div>
              <div
                role="tablist"
                aria-label="Visualização do Controle de Pedidos"
                className="flex flex-row md:flex-col gap-1"
              >
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeSubTab === 'lista'}
                  onClick={() => handleSwitchSubTab('lista')}
                  className={`flex-1 md:flex-initial w-full h-7 px-2 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer ${
                    activeSubTab === 'lista'
                      ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200/80 dark:border-blue-800'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border border-transparent'
                  }`}
                >
                  <ClipboardList className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Planilha (60)</span>
                </button>
                <button
                  type="button"
                  role="tab"
                  aria-selected={activeSubTab === 'historico'}
                  onClick={() => handleSwitchSubTab('historico')}
                  className={`flex-1 md:flex-initial w-full h-7 px-2 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer ${
                    activeSubTab === 'historico'
                      ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200/80 dark:border-blue-800'
                      : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border border-transparent'
                  }`}
                >
                  <History className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">Histórico</span>
                </button>
              </div>
            </div>

            {/* Smart Search inside Left Tower (results open in a centered window) */}
            {activeSubTab === 'lista' && (
              <div
                ref={smartSearchWrapRef}
                className="relative w-full min-w-0 pt-1.5 border-t border-slate-100 dark:border-slate-800"
              >
                <div className={`relative ${smartDropdownOpen ? 'z-50' : ''}`}>
                  <Search
                    className={`w-3.5 h-3.5 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none ${
                      smartSearchEnabled
                        ? 'text-blue-600 dark:text-blue-400'
                        : 'text-slate-400'
                    }`}
                  />
                  <input
                    ref={smartSearchInputRef}
                    type="text"
                    autoComplete="off"
                    value={searchTerm}
                    onChange={e => {
                      const val = e.target.value;
                      setSearchTerm(val);
                      if (smartSearchEnabled) {
                        setSmartFocusedIndex(-1);
                        setSmartDropdownOpen(Boolean(val.trim()) || (smartClientSearch?.recentClients.length ?? 0) > 0);
                      }
                    }}
                    onKeyDown={handleSmartSearchKeyDown}
                    onClick={() => {
                      if (!smartSearchEnabled || !smartClientSearch) return;
                      if (searchTerm.trim()) {
                        setSmartDropdownOpen(true);
                      } else if (smartClientSearch.recentClients.length > 0) {
                        setSmartFocusedIndex(-1);
                        setSmartDropdownOpen(true);
                      }
                    }}
                    onFocus={() => {
                      if (!smartSearchEnabled) return;
                      if (searchTerm.trim()) {
                        setSmartDropdownOpen(true);
                      }
                    }}
                    title={
                      smartSearchEnabled
                        ? 'Pesquisar produtos e clientes (imprimir/registrar), código, CNPJ, pedido ou separador'
                        : 'Buscar pedido, cliente, separador'
                    }
                    placeholder={
                      smartSearchEnabled
                        ? 'Buscar produto, cliente, código...'
                        : 'Buscar pedido, cliente, separador...'
                    }
                    className={`w-full pl-8 outline-none transition ${
                      smartSearchEnabled
                        ? 'h-8.5 pr-7 rounded-lg border border-blue-300 dark:border-blue-500/60 bg-white dark:bg-slate-900 text-[11.5px] text-slate-900 dark:text-slate-100 placeholder:text-slate-400 shadow-xs shadow-blue-500/10 focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15'
                        : 'h-9 pr-8 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 focus:bg-white dark:focus:bg-slate-800 focus:border-blue-500'
                    }`}
                  />
                  {searchTerm && (
                    <button
                      type="button"
                      onClick={() => {
                        setSearchTerm('');
                        setSmartFocusedIndex(-1);
                        setSmartDropdownOpen(false);
                        smartSearchInputRef.current?.focus();
                      }}
                      aria-label="Limpar busca"
                      title="Limpar busca"
                      className="absolute right-1.5 top-1/2 -translate-y-1/2 p-1 rounded text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 cursor-pointer transition"
                    >
                      <X className="w-3 h-3" />
                    </button>
                  )}
                </div>

                {/* Backdrop for Centered Smart Search Window */}
                {smartSearchEnabled &&
                  smartClientSearch &&
                  smartDropdownOpen &&
                  (searchTerm.trim() || smartClientSearch.recentClients.length > 0) && (
                    <div
                      aria-hidden="true"
                      onClick={() => setSmartDropdownOpen(false)}
                      className="fixed inset-0 z-40 bg-slate-950/30 backdrop-blur-[1px]"
                    />
                  )}

                {/* Smart Search Centered Window: Últimas 5 Pesquisas de Clientes */}
                {smartSearchEnabled &&
                  smartClientSearch &&
                  smartDropdownOpen &&
                  !searchTerm.trim() &&
                  smartClientSearch.recentClients.length > 0 && (
                    <div
                      role="dialog"
                      aria-label="Últimas 5 pesquisas de clientes"
                      className="dropdown !fixed !left-1/2 !top-1/2 !-translate-x-1/2 !-translate-y-1/2 !right-auto !mt-0 !w-[min(760px,calc(100vw-2rem))] !max-h-[82vh] !flex !flex-col !z-50 !shadow-2xl"
                    >
                      <div className="dropdown-head items-center gap-2 shrink-0">
                        <span>Últimas 5 Pesquisas de Clientes</span>
                        <div className="flex items-center gap-2">
                          <button
                            type="button"
                            onClick={() => {
                              smartClientSearch.onClearRecent();
                              setSmartDropdownOpen(false);
                            }}
                            className="text-[10px] font-extrabold text-blue-600 dark:text-blue-400 hover:underline cursor-pointer uppercase tracking-wider"
                          >
                            Limpar Histórico
                          </button>
                          <button
                            type="button"
                            onClick={() => setSmartDropdownOpen(false)}
                            aria-label="Fechar janela de busca"
                            title="Fechar (Esc)"
                            className="h-6 w-6 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-500 dark:text-slate-300 inline-flex items-center justify-center cursor-pointer transition"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <div className="suggestions !max-h-none flex-1 min-h-0">
                        {smartClientSearch.recentClients.map((rc, i) => {
                          const liveRecord =
                            smartClientSearch.clients.find(
                              c =>
                                (rc.record._docId &&
                                  String(c._docId) === String(rc.record._docId)) ||
                                (rc.code &&
                                  getClientCode(c, smartClientSearch.clientHeaders) === rc.code)
                            ) || rc.record;
                          const itemObj: SearchResultItem = {
                            category: 'clientes',
                            record: liveRecord,
                            score: 100,
                            quantidade: null,
                            matchedFields: []
                          };
                          const code =
                            rc.code || getClientCode(liveRecord, smartClientSearch.clientHeaders);
                          const inRoute = smartClientSearch.isClientInActiveRoute(liveRecord);

                          return (
                            <div
                              key={rc.key || i}
                              className={`suggestion ${smartFocusedIndex === i ? 'focused' : ''}`}
                              onClick={e => {
                                if ((e.target as HTMLElement).closest('button')) return;
                                setSmartDropdownOpen(false);
                                smartClientSearch.onPrintClient({ record: liveRecord });
                              }}
                            >
                              <div className="s-top">
                                <div className="left-tags">
                                  <span className="type client">Cliente recente</span>
                                  {code && <span className="code">{code}</span>}
                                </div>
                                <div className="s-actions">
                                  <button
                                    className="small"
                                    onClick={e => {
                                      e.stopPropagation();
                                      smartClientSearch.onCopyCode(itemObj);
                                    }}
                                    title="Copiar código do cadastro"
                                    type="button"
                                  >
                                    Copiar
                                  </button>
                                  <button
                                    className="small cnpj"
                                    onClick={e => {
                                      e.stopPropagation();
                                      smartClientSearch.onSaveRecentClient(liveRecord);
                                      smartClientSearch.onCopyCnpj(
                                        rc.cnpj ||
                                          String(liveRecord['CNPJ'] || liveRecord['CPF/CNPJ'] || '')
                                      );
                                    }}
                                    title="Copiar apenas o CNPJ do cliente"
                                    type="button"
                                  >
                                    Copiar CNPJ
                                  </button>
                                  <button
                                    className="small register"
                                    onClick={e => {
                                      e.stopPropagation();
                                      smartClientSearch.onSaveRecentClient(liveRecord);
                                      setSmartDropdownOpen(false);
                                      smartClientSearch.onRegisterClient({
                                        code,
                                        name: rc.name
                                      });
                                    }}
                                    title="Registrar cliente no Controle de Pedidos"
                                    type="button"
                                  >
                                    Registrar
                                  </button>
                                  <button
                                    className={`small inline-flex items-center justify-center ${
                                      inRoute
                                        ? '!bg-emerald-50 !text-emerald-700 !border-emerald-300 dark:!bg-emerald-950/60 dark:!text-emerald-300 dark:!border-emerald-700'
                                        : '!bg-blue-50 !text-blue-700 !border-blue-200 hover:!bg-blue-100 dark:!bg-blue-950/60 dark:!text-blue-300 dark:!border-blue-800 dark:hover:!bg-blue-900/60'
                                    }`}
                                    onClick={e => {
                                      e.stopPropagation();
                                      smartClientSearch.onSaveRecentClient(liveRecord);
                                      smartClientSearch.onAddClientToRoute(liveRecord);
                                    }}
                                    title={
                                      inRoute
                                        ? 'Cliente já está na rota ativa'
                                        : 'Adicionar cliente à lista de rota'
                                    }
                                    aria-label="Adicionar à rota"
                                    type="button"
                                  >
                                    {inRoute ? (
                                      <Check className="w-3.5 h-3.5" />
                                    ) : (
                                      <RouteIcon className="w-3.5 h-3.5" />
                                    )}
                                  </button>
                                  <button
                                    className="small print"
                                    onClick={e => {
                                      e.stopPropagation();
                                      setSmartDropdownOpen(false);
                                      smartClientSearch.onPrintClient({ record: liveRecord });
                                    }}
                                    type="button"
                                  >
                                    🖨 Imprimir
                                  </button>
                                </div>
                              </div>

                              <div className="name-label">Cliente</div>
                              <div className="name">{rc.name}</div>

                              {(rc.fantasia || rc.cnpj || rc.bairro) && (
                                <div className="client-extra">
                                  {rc.fantasia && <span>Fantasia: {rc.fantasia}</span>}
                                  {rc.cnpj && (
                                    <span
                                      className="cnpj-tag-btn"
                                      onClick={e => {
                                        e.stopPropagation();
                                        smartClientSearch.onSaveRecentClient(liveRecord);
                                        smartClientSearch.onCopyCnpj(rc.cnpj);
                                      }}
                                      title="Clique para copiar este CNPJ"
                                    >
                                      CNPJ: {rc.cnpj}
                                      <span className="opacity-70 text-[9px] ml-0.5">📋</span>
                                    </span>
                                  )}
                                  {rc.bairro && <span>Bairro: {rc.bairro}</span>}
                                </div>
                              )}
                            </div>
                          );
                        })}
                      </div>
                    </div>
                  )}

                {/* Smart Search Centered Window: Sugestões Inteligentes (Produtos e Clientes) */}
                {smartSearchEnabled &&
                  smartClientSearch &&
                  smartDropdownOpen &&
                  searchTerm.trim() && (
                    <div
                      role="dialog"
                      aria-label="Sugestões inteligentes de produtos e clientes"
                      className="dropdown !fixed !left-1/2 !top-1/2 !-translate-x-1/2 !-translate-y-1/2 !right-auto !mt-0 !w-[min(760px,calc(100vw-2rem))] !max-h-[82vh] !flex !flex-col !z-50 !shadow-2xl"
                    >
                      <div className="dropdown-head items-center gap-2 shrink-0">
                        <span className="truncate">
                          Sugestões Inteligentes — “{searchTerm.trim()}”
                        </span>
                        <div className="flex items-center gap-2 shrink-0">
                          <span className="hidden sm:inline">↑ ↓ + Enter</span>
                          <button
                            type="button"
                            onClick={() => setSmartDropdownOpen(false)}
                            aria-label="Fechar janela de busca"
                            title="Fechar (Esc)"
                            className="h-6 w-6 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-slate-500 dark:text-slate-300 inline-flex items-center justify-center cursor-pointer transition"
                          >
                            <X className="w-3.5 h-3.5" />
                          </button>
                        </div>
                      </div>
                      <div className="suggestions !max-h-none flex-1 min-h-0">
                        {smartSearchResults.length === 0 ? (
                          <div className="empty" style={{ width: '100%', border: 0, margin: 0 }}>
                            Nenhum resultado direto para este termo.
                          </div>
                        ) : (
                          smartSearchResults.slice(0, 6).map((it, i) => {
                            const isP = it.category === 'produtos';
                            const code = isP
                              ? getProductCode(it.record, smartClientSearch.prodHeaders)
                              : getClientCode(it.record, smartClientSearch.clientHeaders);
                            const name = getName(
                              it,
                              smartClientSearch.prodHeaders,
                              smartClientSearch.clientHeaders
                            );
                            const ex = !isP ? clientExtras(it.record) : null;
                            const inRoute = !isP
                              ? smartClientSearch.isClientInActiveRoute(it.record)
                              : false;

                            return (
                              <div
                                key={`${it.category}-${it.record._docId || i}`}
                                className={`suggestion ${
                                  smartFocusedIndex === i ? 'focused' : ''
                                }`}
                                onClick={e => {
                                  if ((e.target as HTMLElement).closest('button')) return;
                                  setSmartDropdownOpen(false);
                                  handleOpenSmartSearchItem(it);
                                }}
                              >
                                <div className="s-top">
                                  <div className="left-tags">
                                    <span className={`type ${isP ? 'product' : 'client'}`}>
                                      {isP ? 'Produto' : 'Cliente'}
                                    </span>
                                    <span
                                      className="code"
                                      dangerouslySetInnerHTML={{
                                        __html: highlightText(code, searchTerm)
                                      }}
                                    />
                                    {isP && (
                                      <span className="relevance">{it.score}% rel.</span>
                                    )}
                                  </div>
                                  <div className="s-actions">
                                    <button
                                      className="small"
                                      onClick={e => {
                                        e.stopPropagation();
                                        smartClientSearch.onCopyCode(it);
                                      }}
                                      title="Copiar código do cadastro"
                                      type="button"
                                    >
                                      Copiar
                                    </button>
                                    {!isP && (
                                      <button
                                        className="small cnpj"
                                        onClick={e => {
                                          e.stopPropagation();
                                          smartClientSearch.onSaveRecentClient(it.record);
                                          smartClientSearch.onCopyCnpj(
                                            ex?.cnpj ||
                                              String(
                                                it.record['CNPJ'] || it.record['CPF/CNPJ'] || ''
                                              )
                                          );
                                        }}
                                        title="Copiar apenas o CNPJ do cliente"
                                        type="button"
                                      >
                                        Copiar CNPJ
                                      </button>
                                    )}
                                    {!isP && (
                                      <button
                                        className="small register"
                                        onClick={e => {
                                          e.stopPropagation();
                                          smartClientSearch.onSaveRecentClient(it.record);
                                          setSmartDropdownOpen(false);
                                          smartClientSearch.onRegisterClient({
                                            code,
                                            name
                                          });
                                        }}
                                        title="Registrar cliente no Controle de Pedidos"
                                        type="button"
                                      >
                                        Registrar
                                      </button>
                                    )}
                                    {!isP && (
                                      <button
                                        className={`small inline-flex items-center justify-center ${
                                          inRoute
                                            ? '!bg-emerald-50 !text-emerald-700 !border-emerald-300 dark:!bg-emerald-950/60 dark:!text-emerald-300 dark:!border-emerald-700'
                                            : '!bg-blue-50 !text-blue-700 !border-blue-200 hover:!bg-blue-100 dark:!bg-blue-950/60 dark:!text-blue-300 dark:!border-blue-800 dark:hover:!bg-blue-900/60'
                                        }`}
                                        onClick={e => {
                                          e.stopPropagation();
                                          smartClientSearch.onSaveRecentClient(it.record);
                                          smartClientSearch.onAddClientToRoute(it.record);
                                        }}
                                        title={
                                          inRoute
                                            ? 'Cliente já está na rota ativa'
                                            : 'Adicionar cliente à lista de rota'
                                        }
                                        aria-label="Adicionar à rota"
                                        type="button"
                                      >
                                        {inRoute ? (
                                          <Check className="w-3.5 h-3.5" />
                                        ) : (
                                          <RouteIcon className="w-3.5 h-3.5" />
                                        )}
                                      </button>
                                    )}
                                    {!isP && (
                                      <button
                                        className="small print"
                                        onClick={e => {
                                          e.stopPropagation();
                                          setSmartDropdownOpen(false);
                                          smartClientSearch.onPrintClient(it);
                                        }}
                                        type="button"
                                      >
                                        🖨 Imprimir
                                      </button>
                                    )}
                                  </div>
                                </div>

                                <div className="name-label">{isP ? 'Produto' : 'Cliente'}</div>
                                <div
                                  className="name"
                                  dangerouslySetInnerHTML={{
                                    __html: highlightText(name, searchTerm)
                                  }}
                                />

                                {ex && (ex.fantasia || ex.cnpj || ex.bairro || ex.cep) && (
                                  <div className="client-extra">
                                    {ex.fantasia && (
                                      <span>
                                        Fantasia:{' '}
                                        <span
                                          dangerouslySetInnerHTML={{
                                            __html: highlightText(ex.fantasia, searchTerm)
                                          }}
                                        />
                                      </span>
                                    )}
                                    {ex.cnpj && (
                                      <span
                                        className="cnpj-tag-btn"
                                        onClick={e => {
                                          e.stopPropagation();
                                          smartClientSearch.onSaveRecentClient(it.record);
                                          smartClientSearch.onCopyCnpj(ex.cnpj);
                                        }}
                                        title="Clique para copiar este CNPJ"
                                      >
                                        CNPJ:{' '}
                                        <span
                                          dangerouslySetInnerHTML={{
                                            __html: highlightText(ex.cnpj, searchTerm)
                                          }}
                                        />
                                        <span className="opacity-70 text-[9px] ml-0.5">📋</span>
                                      </span>
                                    )}
                                    {ex.bairro && (
                                      <span>
                                        Bairro:{' '}
                                        <span
                                          dangerouslySetInnerHTML={{
                                            __html: highlightText(ex.bairro, searchTerm)
                                          }}
                                        />
                                      </span>
                                    )}
                                    {ex.cep && (
                                      <span>
                                        CEP:{' '}
                                        <span
                                          dangerouslySetInnerHTML={{
                                            __html: highlightText(ex.cep, searchTerm)
                                          }}
                                        />
                                      </span>
                                    )}
                                  </div>
                                )}
                              </div>
                            );
                          })
                        )}
                      </div>
                    </div>
                  )}
              </div>
            )}

            {/* Vertical Row Filters (when viewing Lista) */}
            {activeSubTab === 'lista' && (
              <div className="pt-1.5 border-t border-slate-100 dark:border-slate-800 space-y-1">
                <div className="px-1 text-[9px] font-extrabold uppercase tracking-wider text-slate-400 dark:text-slate-500">
                  Filtros
                </div>
                <div
                  role="tablist"
                  aria-label="Filtros da lista de pedidos"
                  className="grid grid-cols-2 sm:grid-cols-4 md:flex md:flex-col gap-1"
                >
                  <button
                    type="button"
                    role="tab"
                    aria-selected={rowFilter === 'all'}
                    title="Todas (60)"
                    aria-label="Todas as 60 linhas"
                    onClick={() => setRowFilter('all')}
                    className={`w-full h-7 px-2 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer ${
                      rowFilter === 'all'
                        ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200/80 dark:border-blue-800'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border border-transparent'
                    }`}
                  >
                    <List className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">Todas (60)</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={rowFilter === 'filled'}
                    title={`Preenchidos (${filledCount})`}
                    aria-label={`Preenchidos (${filledCount})`}
                    onClick={() => setRowFilter('filled')}
                    className={`w-full h-7 px-2 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer ${
                      rowFilter === 'filled'
                        ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200/80 dark:border-blue-800'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border border-transparent'
                    }`}
                  >
                    <ListChecks className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">Preenchidos ({filledCount})</span>
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={rowFilter === 'pending_sep'}
                    title="Sem separador"
                    aria-label="Filtrar pedidos sem separador"
                    onClick={() => setRowFilter('pending_sep')}
                    className={`w-full h-7 px-2 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer ${
                      rowFilter === 'pending_sep'
                        ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200/80 dark:border-blue-800'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border border-transparent'
                    }`}
                  >
                    <UserMinus className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">Sem separador</span>
                  </button>
                  {(pendingRequests.length > 0 || rowFilter === 'solicitacoes') && (
                    <button
                      type="button"
                      role="tab"
                      aria-selected={rowFilter === 'solicitacoes'}
                      onClick={() => setRowFilter('solicitacoes')}
                      title={`Solicitações pendentes (${pendingRequests.length})`}
                      aria-label={`Filtrar pedidos com solicitação pendente (${pendingRequests.length})`}
                      className={`w-full h-7 px-2 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer ${
                        rowFilter === 'solicitacoes'
                          ? 'bg-amber-500 text-white shadow-sm'
                          : 'text-amber-700 dark:text-amber-300 bg-amber-50/80 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 border border-amber-200/80 dark:border-amber-800'
                      }`}
                    >
                      <Clock className="w-3.5 h-3.5 shrink-0" />
                      <span className="truncate">Solicitações ({pendingRequests.length})</span>
                    </button>
                  )}
                  <button
                    type="button"
                    role="tab"
                    aria-selected={rowFilter === 'dados'}
                    onClick={() => setRowFilter('dados')}
                    title="Exibir dados e estatísticas de separação"
                    aria-label="Exibir dados e estatísticas de separação"
                    className={`w-full h-7 px-2 rounded-lg text-[11px] font-bold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer ${
                      rowFilter === 'dados'
                        ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200/80 dark:border-blue-800'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800 border border-transparent'
                    }`}
                  >
                    <BarChart3 className="w-3.5 h-3.5 shrink-0" />
                    <span className="truncate">Dados</span>
                  </button>
                </div>
              </div>
            )}

            {/* Collapsible Actions Section */}
            <div className="pt-1.5 border-t border-slate-100 dark:border-slate-800 space-y-1">
              <button
                type="button"
                onClick={toggleHeaderExpanded}
                aria-expanded={isHeaderExpanded}
                aria-controls="controle-pedidos-admin-header-details"
                className="w-full px-1 py-0.5 flex items-center justify-between text-[9px] font-extrabold uppercase tracking-wider text-slate-400 dark:text-slate-500 hover:text-slate-600 dark:hover:text-slate-300 transition cursor-pointer"
              >
                <span>Ações</span>
                {isHeaderExpanded ? (
                  <ChevronUp className="w-3 h-3" />
                ) : (
                  <ChevronDown className="w-3 h-3" />
                )}
              </button>

              {isHeaderExpanded && (
                <div
                  id="controle-pedidos-admin-header-details"
                  className="grid grid-cols-2 sm:grid-cols-3 md:flex md:flex-col gap-1"
                >
                  <button
                    type="button"
                    onClick={() => loadCurrent(false, true)}
                    disabled={loading}
                    title="Atualizar lista"
                    className="w-full h-7 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer"
                  >
                    <RefreshCw className={`w-3 h-3 shrink-0 ${loading ? 'animate-spin' : ''}`} />
                    <span className="truncate">Atualizar</span>
                  </button>

                  {activeSubTab === 'lista' && (
                    <>
                      <button
                        type="button"
                        disabled={togglingCurrentStatus}
                        onClick={requestToggleCurrentSheetStatus}
                        title={
                          orderData.status === 'aberto'
                            ? 'Planilha de hoje marcada como Em aberto (seguirá visível após 00h). Clique para marcar como Concluída.'
                            : 'Marcar planilha de hoje como Em aberto (seguirá disponível para os separadores mesmo após 00h).'
                        }
                        className={`w-full h-7 px-2 rounded-lg border text-[11px] font-bold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer disabled:opacity-60 ${
                          orderData.status === 'aberto'
                            ? 'border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/50 text-amber-800 dark:text-amber-300 hover:bg-amber-100 dark:hover:bg-amber-900/50'
                            : 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/35 text-emerald-800 dark:text-emerald-300 hover:bg-emerald-100 dark:hover:bg-emerald-900/45'
                        }`}
                      >
                        {togglingCurrentStatus ? (
                          <Loader2 className="w-3 h-3 animate-spin shrink-0" />
                        ) : orderData.status === 'aberto' ? (
                          <Clock className="w-3 h-3 shrink-0" />
                        ) : (
                          <CheckCircle2 className="w-3 h-3 shrink-0" />
                        )}
                        <span className="truncate">
                          {orderData.status === 'aberto' ? 'Em aberto' : 'Concluída'}
                        </span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setShowQrModal(true)}
                        title="QR Code / Link público"
                        className="w-full h-7 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer"
                      >
                        <QrCode className="w-3 h-3 text-blue-600 dark:text-blue-400 shrink-0" />
                        <span className="truncate">QR / Link</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => printSheet(orderData)}
                        title="Imprimir planilha"
                        className="w-full h-7 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-[11px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer"
                      >
                        <Printer className="w-3 h-3 shrink-0" />
                        <span className="truncate">Imprimir</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => setConfirmArchive(true)}
                        disabled={archiving}
                        title="Arquivar e Limpar"
                        className="w-full h-7 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:border-rose-200 dark:hover:border-rose-800 text-slate-600 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 text-[11px] font-semibold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer"
                      >
                        <Trash2 className="w-3 h-3 shrink-0" />
                        <span className="truncate">Arquivar</span>
                      </button>

                      <button
                        type="button"
                        onClick={() => {
                          pendingOpsRef.current = [];
                          void persistNow(orderData, true);
                        }}
                        disabled={saving}
                        title="Salvar planilha"
                        className="w-full h-8 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-[11px] font-bold inline-flex items-center justify-center gap-1.5 whitespace-nowrap shadow-sm shadow-blue-500/20 transition cursor-pointer"
                      >
                        <Save className="w-3.5 h-3.5 shrink-0" />
                        <span className="truncate">{saving ? 'Salvando...' : 'Salvar'}</span>
                      </button>
                    </>
                  )}
                </div>
              )}
            </div>
          </aside>
        ) : (
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl px-3 py-2.5 sm:px-5 sm:py-3.5 space-y-2.5 sm:space-y-3">
            {errorMessage && (
              <div className="px-3.5 py-2.5 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
                {errorMessage}
              </div>
            )}

            {/* Public Search & Filter Row (unchanged) */}
            {activeSubTab === 'lista' && (
              <div className="flex flex-col md:flex-row md:items-center justify-between gap-2.5 sm:gap-3 min-w-0">
                <div className="relative w-full md:flex-1 min-w-0 md:max-w-md">
                  <div className="relative">
                    <Search className="w-4 h-4 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none text-slate-400" />
                    <input
                      type="text"
                      autoComplete="off"
                      value={searchTerm}
                      onChange={e => setSearchTerm(e.target.value)}
                      placeholder="Buscar pedido, cliente, separador..."
                      className="w-full h-9 pl-9 pr-8 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/70 text-xs text-slate-900 dark:text-slate-100 placeholder:text-slate-400 outline-none focus:bg-white dark:focus:bg-slate-800 focus:border-blue-500 transition"
                    />
                    {searchTerm && (
                      <button
                        type="button"
                        onClick={() => setSearchTerm('')}
                        aria-label="Limpar busca"
                        className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
                      >
                        <X className="w-3.5 h-3.5" />
                      </button>
                    )}
                  </div>
                </div>

                <div className="flex flex-col sm:flex-row sm:items-center md:justify-end gap-2 sm:gap-3 w-full md:w-auto min-w-0">
                  <div
                    role="tablist"
                    aria-label="Filtros da lista de pedidos"
                    className="flex w-full sm:inline-flex sm:w-auto items-center justify-between sm:justify-start gap-1 p-1 rounded-xl bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 min-w-0"
                  >
                    <button
                      type="button"
                      role="tab"
                      aria-selected={rowFilter === 'all'}
                      title="Todas (60)"
                      aria-label="Todas as 60 linhas"
                      onClick={() => setRowFilter('all')}
                      className={`flex-1 sm:flex-initial h-8 sm:h-7 px-1.5 sm:px-2.5 rounded-lg text-[11px] font-bold whitespace-nowrap inline-flex items-center justify-center gap-1 transition cursor-pointer ${
                        rowFilter === 'all'
                          ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-sm'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <List className="w-4 h-4 sm:hidden shrink-0" />
                      <span className="hidden sm:inline">Todas (60)</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={rowFilter === 'filled'}
                      title={`Preenchidos (${filledCount})`}
                      aria-label={`Preenchidos (${filledCount})`}
                      onClick={() => setRowFilter('filled')}
                      className={`flex-1 sm:flex-initial h-8 sm:h-7 px-1.5 sm:px-2.5 rounded-lg text-[11px] font-bold whitespace-nowrap inline-flex items-center justify-center gap-1 transition cursor-pointer ${
                        rowFilter === 'filled'
                          ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-sm'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <ListChecks className="w-4 h-4 sm:hidden shrink-0" />
                      <span className="sm:hidden text-[10px] font-['JetBrains_Mono',monospace] tabular-nums">
                        {filledCount}
                      </span>
                      <span className="hidden sm:inline">Preenchidos ({filledCount})</span>
                    </button>
                    <button
                      type="button"
                      role="tab"
                      aria-selected={rowFilter === 'pending_sep'}
                      title="Sem separador"
                      aria-label="Filtrar pedidos sem separador"
                      onClick={() => setRowFilter('pending_sep')}
                      className={`flex-1 sm:flex-initial h-8 sm:h-7 px-1.5 sm:px-2.5 rounded-lg text-[11px] font-bold whitespace-nowrap inline-flex items-center justify-center gap-1 transition cursor-pointer ${
                        rowFilter === 'pending_sep'
                          ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-sm'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <UserMinus className="w-4 h-4 sm:hidden shrink-0" />
                      <span className="hidden sm:inline">Sem separador</span>
                    </button>
                    {(pendingRequests.length > 0 || rowFilter === 'solicitacoes') && (
                      <button
                        type="button"
                        role="tab"
                        aria-selected={rowFilter === 'solicitacoes'}
                        onClick={() => setRowFilter('solicitacoes')}
                        title={`Solicitações pendentes (${pendingRequests.length})`}
                        aria-label={`Filtrar pedidos com solicitação pendente (${pendingRequests.length})`}
                        className={`flex-1 sm:flex-initial h-8 sm:h-7 px-1.5 sm:px-2.5 rounded-lg text-[11px] font-bold whitespace-nowrap inline-flex items-center justify-center gap-1 transition cursor-pointer ${
                          rowFilter === 'solicitacoes'
                            ? 'bg-amber-500 text-white shadow-sm'
                            : 'text-amber-700 dark:text-amber-300 bg-amber-50/80 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50'
                        }`}
                      >
                        <Clock className="w-4 h-4 sm:w-3 sm:h-3 shrink-0" />
                        <span className="sm:hidden text-[10px] font-['JetBrains_Mono',monospace] tabular-nums">
                          {pendingRequests.length}
                        </span>
                        <span className="hidden sm:inline">Solicitações ({pendingRequests.length})</span>
                      </button>
                    )}
                    <button
                      type="button"
                      role="tab"
                      aria-selected={rowFilter === 'dados'}
                      onClick={() => setRowFilter('dados')}
                      title="Exibir dados e estatísticas de separação"
                      aria-label="Exibir dados e estatísticas de separação"
                      className={`flex-1 sm:flex-initial h-8 sm:h-7 px-1.5 sm:px-2.5 rounded-lg text-[11px] font-bold whitespace-nowrap inline-flex items-center justify-center gap-1 transition cursor-pointer ${
                        rowFilter === 'dados'
                          ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-sm'
                          : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                      }`}
                    >
                      <BarChart3 className="w-4 h-4 sm:w-3.5 sm:h-3.5 shrink-0" />
                      <span className="hidden sm:inline">Dados</span>
                    </button>
                    <span
                      aria-hidden="true"
                      className="w-px h-4 bg-slate-300/80 dark:bg-slate-700 mx-0.5 shrink-0"
                    />
                    <button
                      type="button"
                      onClick={onToggleTheme}
                      title={isDark ? 'Alternar para modo claro' : 'Alternar para modo noturno'}
                      aria-label={isDark ? 'Alternar para modo claro' : 'Alternar para modo noturno'}
                      aria-pressed={isDark}
                      className="flex-1 sm:flex-initial h-8 sm:h-7 sm:w-7 px-1.5 sm:px-0 rounded-lg text-[11px] font-bold whitespace-nowrap inline-flex items-center justify-center transition cursor-pointer text-slate-600 dark:text-amber-400 hover:bg-white dark:hover:bg-slate-900 hover:text-blue-600 dark:hover:text-amber-300 shrink-0"
                    >
                      {isDark ? (
                        <Sun className="w-4 h-4 sm:w-3.5 sm:h-3.5 shrink-0" />
                      ) : (
                        <Moon className="w-4 h-4 sm:w-3.5 sm:h-3.5 shrink-0" />
                      )}
                    </button>
                  </div>

                  {(activeOpenHistory || latestArchived || updatedTimeLabel) && (
                    <div className="flex items-center justify-end gap-2 w-full sm:w-auto shrink-0">
                      {activeOpenHistory ? (
                        <button
                          type="button"
                          onClick={() =>
                            onToast?.(
                              `Planilha de ${activeOpenHistory.dateLabel} ainda está em aberto pelo ADM. A nova planilha só será liberada quando esta for concluída.`
                            )
                          }
                          title={`Planilha arquivada de ${activeOpenHistory.dateLabel} está Em aberto para continuar a separação`}
                          aria-label={`Planilha de ${activeOpenHistory.dateLabel} em aberto`}
                          className="h-8 px-2.5 rounded-lg border border-amber-300 dark:border-amber-700 bg-amber-50 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 text-[11px] font-bold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer shrink-0"
                        >
                          <History className="w-3.5 h-3.5 shrink-0" />
                          <span className="font-['JetBrains_Mono',monospace] tabular-nums">
                            {activeOpenHistory.dateLabel}
                          </span>
                          <span className="hidden sm:inline">· Em aberto</span>
                        </button>
                      ) : latestArchived ? (
                        <button
                          type="button"
                          onClick={() => {
                            setOpenSepPicker(null);
                            setPublicViewArchived(prev => !prev);
                          }}
                          aria-pressed={publicViewArchived}
                          title={
                            publicViewArchived
                              ? `Voltar para a planilha de hoje (${orderData.dateLabel})`
                              : `Visualizar última planilha arquivada (${latestArchived.dateLabel}) para continuar separação`
                          }
                          aria-label={
                            publicViewArchived
                              ? `Voltar para planilha atual de ${orderData.dateLabel}`
                              : `Ver última planilha arquivada de ${latestArchived.dateLabel}`
                          }
                          className={`h-8 px-2.5 rounded-lg border text-[11px] font-bold inline-flex items-center gap-1.5 whitespace-nowrap transition cursor-pointer shrink-0 ${
                            publicViewArchived
                              ? 'border-blue-500 bg-blue-600 text-white hover:bg-blue-700 shadow-xs'
                              : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 hover:border-blue-300 dark:hover:border-blue-700'
                          }`}
                        >
                          <History className="w-3.5 h-3.5 shrink-0" />
                          <span className="font-['JetBrains_Mono',monospace] tabular-nums">
                            {publicViewArchived ? `Hoje (${orderData.dateLabel})` : latestArchived.dateLabel}
                          </span>
                        </button>
                      ) : null}

                      {updatedTimeLabel && (
                        <span className="text-[11px] text-slate-500 dark:text-slate-400 font-['JetBrains_Mono',monospace] tabular-nums whitespace-nowrap shrink-0">
                          Atualizado às {updatedTimeLabel}
                        </span>
                      )}
                    </div>
                  )}
                </div>
              </div>
            )}
          </section>
        )}

        {/* Right Content Column (~90% width in Admin mode; identical stacking in Public mode) */}
        <div className={isAdmin ? 'flex-1 min-w-0 space-y-2' : 'space-y-3 sm:space-y-4'}>
          {/* Admin Notices & Confirmations */}
          {isAdmin && rolloverNotice && (
            <div className="flex items-center justify-between gap-3 px-3 py-2 rounded-xl bg-blue-50 dark:bg-blue-950/40 border border-blue-200 dark:border-blue-800 text-xs text-blue-800 dark:text-blue-200">
              <span>{rolloverNotice}</span>
              <button
                type="button"
                onClick={() => setRolloverNotice(null)}
                aria-label="Fechar aviso"
                className="p-1 rounded hover:bg-blue-100 dark:hover:bg-blue-900/60 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </div>
          )}

          {isAdmin && errorMessage && (
            <div className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
              {errorMessage}
            </div>
          )}

          {confirmArchive && isAdmin && (
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 px-4 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800 text-xs text-amber-900 dark:text-amber-200">
              <span>
                {hasDailyOrderContent(orderData)
                  ? 'Deseja salvar esta lista atual no Histórico e limpar todas as 60 linhas agora?'
                  : 'Limpar os campos e reiniciar a planilha de hoje?'}
              </span>
              <div className="flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => setConfirmArchive(false)}
                  className="h-7 px-3 rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 text-slate-700 dark:text-slate-200 font-semibold cursor-pointer"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  onClick={handleArchiveAndClear}
                  disabled={archiving}
                  className="h-7 px-3 rounded-lg bg-rose-600 hover:bg-rose-700 text-white font-bold cursor-pointer"
                >
                  {archiving ? 'Arquivando...' : 'Confirmar'}
                </button>
              </div>
            </div>
          )}

        {/* SUBTAB 1: 60-ROW ORDER SHEET (MATCHING ATTACHED IMAGE STRUCTURE) */}
        {isAdmin && (
          <>
            <datalist id="controle-pedidos-clientes-list">
              {clientSuggestions.slice(0, 400).map((name, i) => (
                <option key={i} value={name} />
              ))}
            </datalist>
            <datalist id="controle-pedidos-separadores-list">
              {savedSeparators.map((name, i) => (
                <option key={i} value={name} />
              ))}
            </datalist>
          </>
        )}

        {activeSubTab === 'lista' && (
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl overflow-clip">
            {/* Sheet Banner mirroring image header (+ 15 DE ONTEM | CONTROLE DE PEDIDOS | 18/12/2026) */}
            <div
              className={`border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 grid grid-cols-1 sm:grid-cols-[1fr_auto_1fr] items-center ${
                isAdmin
                  ? 'px-2.5 sm:px-3.5 py-1.5 gap-1.5'
                  : 'px-3 sm:px-6 py-3 sm:py-3.5 gap-1.5 sm:gap-2.5'
              }`}
            >
              <div className={`min-w-0 ${!isAdmin && !displayedOrderData.notaAnterior ? 'hidden sm:block' : 'text-center sm:text-left'}`}>
                {isAdmin ? (
                  <input
                    type="text"
                    aria-label="Observação ou pendência anterior"
                    placeholder="Ex: + 15 DE ONTEM"
                    value={orderData.notaAnterior}
                    onChange={e => handleNotaChange(e.target.value)}
                    onBlur={() => {
                      if (pendingOpsRef.current.length > 0) void flushPendingOps(false);
                    }}
                    onKeyDown={e => {
                      if (e.key === 'Enter') {
                        e.currentTarget.blur();
                      }
                    }}
                    maxLength={80}
                    className="w-full sm:max-w-[220px] h-7 px-2 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-bold uppercase text-slate-800 dark:text-slate-100 placeholder:text-slate-400 placeholder:font-normal outline-none focus:border-blue-500 transition"
                  />
                ) : (
                  <span className="text-[11px] sm:text-xs font-bold uppercase tracking-wide text-slate-700 dark:text-slate-300 break-words">
                    {displayedOrderData.notaAnterior || ''}
                  </span>
                )}
              </div>

              <div className="text-center">
                <span
                  className={`font-black tracking-wider uppercase text-slate-900 dark:text-white font-['Plus_Jakarta_Sans',sans-serif] ${
                    isAdmin ? 'text-xs sm:text-sm' : 'text-sm sm:text-base'
                  }`}
                >
                  CONTROLE DE PEDIDOS
                </span>
              </div>

              <div
                className={`flex flex-wrap items-center justify-center sm:justify-end gap-1.5 font-bold text-slate-700 dark:text-slate-200 font-['JetBrains_Mono',monospace] tabular-nums ${
                  isAdmin ? 'text-[10.5px] sm:text-[11px]' : 'sm:gap-2 text-[11px] sm:text-xs'
                }`}
              >
                {isViewingArchivedPublic && (
                  <span
                    className={`text-[10px] font-sans font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border ${
                      activePublicArchived?.status === 'aberto'
                        ? 'bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-700'
                        : 'bg-blue-100 dark:bg-blue-950/60 text-blue-800 dark:text-blue-300 border-blue-200 dark:border-blue-800'
                    }`}
                  >
                    {activePublicArchived?.status === 'aberto' ? 'Em aberto' : 'Arquivada'}
                  </span>
                )}
                {isAdmin && orderData.status === 'aberto' && (
                  <span className="text-[9.5px] font-sans font-bold uppercase tracking-wider px-1.5 py-0.5 rounded border bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border-amber-300 dark:border-amber-700">
                    Em aberto
                  </span>
                )}
                <Calendar className={`${isAdmin ? 'w-3 h-3' : 'w-3.5 h-3.5'} text-blue-600 dark:text-blue-400 shrink-0`} />
                <span>{displayedOrderData.dateLabel}</span>
              </div>
            </div>

            {/* Live Pre-Separator Queue Bar (always shows the next 2 free separators regardless of table filter) */}
            {preSeparatorQueueData.numberedSeparators.length > 0 && (
              <div
                className={`border-b border-slate-200 dark:border-slate-800 bg-blue-50/45 dark:bg-blue-950/20 flex flex-wrap items-center gap-1.5 sm:gap-2 ${
                  isAdmin ? 'px-2.5 sm:px-3.5 py-1.5' : 'px-3 sm:px-6 py-2'
                }`}
              >
                <span className="text-[10px] font-extrabold uppercase tracking-wider text-slate-600 dark:text-slate-300 shrink-0">
                  Próximos da fila:
                </span>
                {preSeparatorQueueData.queue.length > 0 ? (
                  preSeparatorQueueData.queue.map((qName, idx) => {
                    const qColor = getSeparatorColor(qName);
                    return (
                      <span
                        key={qName}
                        className="inline-flex items-center gap-1.5 px-2 py-0.5 rounded-md border border-slate-200/90 dark:border-slate-700 bg-white dark:bg-slate-900 text-[11px] font-bold uppercase shadow-xs"
                      >
                        <span className="font-['JetBrains_Mono',monospace] text-[10px] font-black text-blue-600 dark:text-blue-400">
                          {idx + 1}º
                        </span>
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${qColor?.dot || 'bg-slate-400'}`}
                          aria-hidden="true"
                        />
                        <span className={`truncate max-w-[160px] ${qColor?.text || 'text-slate-800 dark:text-slate-200'}`}>
                          {qName}
                        </span>
                      </span>
                    );
                  })
                ) : (
                  <span className="text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                    {preSeparatorQueueData.activeSeparators.length === 0
                      ? preSeparatorQueueData.blockedSeparators.length > 0 &&
                        preSeparatorQueueData.notStartedSeparators.length === 0 &&
                        preSeparatorQueueData.departedSeparators.length === 0
                        ? 'Todos os separadores da fila estão bloqueados.'
                        : 'Nenhum separador ativo no horário do turno.'
                      : 'Todos os separadores ativos estão em separação no momento.'}
                  </span>
                )}
              </div>
            )}

            {/* ADM Notice when an archived sheet is still Em aberto for the public */}
            {isAdmin && activeOpenHistory && (
              <div className="px-4 sm:px-6 py-2.5 border-b border-amber-200 dark:border-amber-800/80 bg-amber-50/90 dark:bg-amber-950/40 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs">
                <div className="flex items-center gap-2 text-amber-900 dark:text-amber-200 min-w-0">
                  <History className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                  <span>
                    Planilha arquivada de{' '}
                    <strong className="font-['JetBrains_Mono',monospace]">
                      {activeOpenHistory.dateLabel}
                    </strong>{' '}
                    está <strong>Em aberto</strong> — a lista de hoje só ficará visível ao público quando ela for concluída.
                    {(archivedPendingByHistoryId.get(activeOpenHistory.id)?.length || 0) > 0 && (
                      <span className="ml-1 font-bold">
                        ({archivedPendingByHistoryId.get(activeOpenHistory.id)?.length} solicitação(ões) pendente(s))
                      </span>
                    )}
                  </span>
                </div>
                <div className="flex items-center gap-2 shrink-0">
                  <button
                    type="button"
                    onClick={() => {
                      handleSwitchSubTab('historico');
                      setExpandedHistoryId(activeOpenHistory.id);
                    }}
                    className="h-7 px-2.5 rounded-lg border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 hover:bg-amber-100/70 dark:hover:bg-amber-900/50 text-amber-900 dark:text-amber-200 text-[11px] font-bold whitespace-nowrap cursor-pointer transition"
                  >
                    Ver no Histórico
                  </button>
                  <button
                    type="button"
                    disabled={updatingHistoryStatusId === activeOpenHistory.id}
                    onClick={() => requestToggleHistoryStatus(activeOpenHistory, 'concluido')}
                    className="h-7 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap cursor-pointer transition"
                  >
                    {updatingHistoryStatusId === activeOpenHistory.id ? (
                      <Loader2 className="w-3 h-3 animate-spin" />
                    ) : (
                      <CheckCircle2 className="w-3 h-3" />
                    )}
                    <span>Marcar concluída</span>
                  </button>
                </div>
              </div>
            )}

            {/* ADM Pending Separation Requests Banner */}
            {isAdmin && pendingRequests.length > 0 && rowFilter !== 'dados' && (
              <div className="px-4 sm:px-6 py-3 border-b border-amber-200 dark:border-amber-800/80 bg-amber-50/85 dark:bg-amber-950/35 space-y-2.5">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div className="flex items-center gap-2 text-xs font-extrabold text-amber-900 dark:text-amber-200">
                    <Clock className="w-4 h-4 text-amber-600 dark:text-amber-400 shrink-0" />
                    <span>
                      {pendingRequests.length === 1
                        ? '1 solicitação de separação aguardando confirmação'
                        : `${pendingRequests.length} solicitações de separação aguardando confirmação`}
                    </span>
                  </div>
                  {pendingRequests.length >= 2 && (
                    <button
                      type="button"
                      disabled={resolvingPedido !== null}
                      onClick={() => handleAdminResolveRequest('accept', undefined, true)}
                      className="h-7 px-3 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-[11px] font-bold inline-flex items-center gap-1 whitespace-nowrap cursor-pointer transition"
                    >
                      {resolvingPedido === 'all' ? (
                        <Loader2 className="w-3 h-3 animate-spin" />
                      ) : (
                        <Check className="w-3 h-3 stroke-[2.5]" />
                      )}
                      <span>Aceitar todas</span>
                    </button>
                  )}
                </div>

                <div className="flex flex-wrap gap-2">
                  {pendingRequests.map(reqItem => {
                    const isBusy = resolvingPedido === reqItem.pedido || resolvingPedido === 'all';
                    const sepColor = getSeparatorColor(reqItem.separador);
                    const reqDupSeq = clientDuplicateSeqs[reqItem.pedido - 1] || 0;
                    const liveReqCliente =
                      displayedOrderData.rows[reqItem.pedido - 1]?.cliente?.trim() || reqItem.cliente;
                    return (
                      <div
                        key={reqItem.id}
                        className="inline-flex items-center gap-2 pl-2.5 pr-1.5 py-1 rounded-xl bg-white dark:bg-slate-900 border border-amber-200/90 dark:border-amber-800 text-[11px] max-w-full"
                      >
                        <span className="font-['JetBrains_Mono',monospace] font-extrabold text-slate-900 dark:text-white shrink-0">
                          #{reqItem.pedido}
                        </span>
                        <span
                          title={
                            reqDupSeq > 0 || liveReqCliente.length > 20
                              ? liveReqCliente
                              : undefined
                          }
                          className="font-bold uppercase text-slate-700 dark:text-slate-200 truncate max-w-[160px]"
                        >
                          {formatClienteDisplay(liveReqCliente, 20, reqDupSeq)}
                        </span>
                        <span className="text-slate-400 shrink-0">→</span>
                        <span
                          className={`font-extrabold uppercase truncate max-w-[110px] ${
                            sepColor?.text || 'text-amber-700 dark:text-amber-300'
                          }`}
                        >
                          {reqItem.separador}
                        </span>
                        <div className="flex items-center gap-1 shrink-0 ml-0.5">
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleAdminResolveRequest('accept', reqItem.pedido)}
                            title={`Aceitar ${reqItem.separador} no pedido ${reqItem.pedido}`}
                            aria-label={`Aceitar solicitação do pedido ${reqItem.pedido}`}
                            className="h-6 px-2 rounded-md bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-[10px] font-bold inline-flex items-center gap-0.5 cursor-pointer transition"
                          >
                            {isBusy ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Check className="w-3 h-3 stroke-[3]" />
                            )}
                            <span>Aceitar</span>
                          </button>
                          <button
                            type="button"
                            disabled={isBusy}
                            onClick={() => handleAdminResolveRequest('reject', reqItem.pedido)}
                            title={`Recusar solicitação do pedido ${reqItem.pedido}`}
                            aria-label={`Recusar solicitação do pedido ${reqItem.pedido}`}
                            className="h-6 w-6 rounded-md border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 disabled:opacity-50 inline-flex items-center justify-center cursor-pointer transition"
                          >
                            <X className="w-3 h-3 stroke-[2.5]" />
                          </button>
                        </div>
                      </div>
                    );
                  })}
                </div>
              </div>
            )}



            {/* Dados Tab (Live stats) or Table Grid (4 Columns: PEDIDO | CLIENTE: | SEPARADOR: | OBS:) */}
            {loading ? (
              <div className="p-4 space-y-2">
                {Array.from({ length: 12 }).map((_, idx) => (
                  <div
                    key={idx}
                    className="h-9 rounded-lg bg-slate-100 dark:bg-slate-800/70 animate-pulse"
                  />
                ))}
              </div>
            ) : rowFilter === 'dados' ? (
              <div className="p-3 sm:p-6 space-y-4 sm:space-y-6">
                {/* Summary Metrics */}
                <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5 sm:gap-3">
                  <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 sm:p-4 space-y-1 min-w-0">
                    <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 leading-tight block">
                      Total de pedidos
                    </span>
                    <div className="text-xl sm:text-3xl font-extrabold text-slate-900 dark:text-white font-['JetBrains_Mono',monospace] tabular-nums">
                      {orderStats.totalTracked}
                    </div>
                    <div className="text-[10px] sm:text-[11px] text-slate-500 dark:text-slate-400 tabular-nums leading-tight">
                      {orderStats.priorityTotal > 0
                        ? `${orderStats.priorityTotal} com prioridade`
                        : `${filledCount} linha(s) preenchida(s)`}
                    </div>
                  </div>

                  <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-900/70 bg-emerald-50/50 dark:bg-emerald-950/25 p-3 sm:p-4 space-y-1 min-w-0">
                    <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 leading-tight block">
                      Separados
                    </span>
                    <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                      <span className="text-xl sm:text-3xl font-extrabold text-emerald-700 dark:text-emerald-400 font-['JetBrains_Mono',monospace] tabular-nums">
                        {orderStats.separatedPct}
                      </span>
                      <span className="text-xs sm:text-sm font-bold text-emerald-600/80 dark:text-emerald-300/80 font-['JetBrains_Mono',monospace] tabular-nums">
                        ({orderStats.separatedCount})
                      </span>
                    </div>
                    <div className="text-[10px] sm:text-[11px] text-emerald-700/80 dark:text-emerald-300/80 leading-tight">
                      pedidos com separador
                    </div>
                  </div>

                  <div className="rounded-xl border border-amber-200/80 dark:border-amber-900/70 bg-amber-50/50 dark:bg-amber-950/25 p-3 sm:p-4 space-y-1 min-w-0">
                    <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400 leading-tight block">
                      Sem separador
                    </span>
                    <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5">
                      <span className="text-xl sm:text-3xl font-extrabold text-amber-700 dark:text-amber-400 font-['JetBrains_Mono',monospace] tabular-nums">
                        {orderStats.withoutSepPct}
                      </span>
                      <span className="text-xs sm:text-sm font-bold text-amber-600/80 dark:text-amber-300/80 font-['JetBrains_Mono',monospace] tabular-nums">
                        ({orderStats.withoutSepCount})
                      </span>
                    </div>
                    <div className="text-[10px] sm:text-[11px] text-amber-700/80 dark:text-amber-300/80 leading-tight">
                      aguardando separador
                    </div>
                  </div>

                  <div className="rounded-xl border border-blue-200/80 dark:border-blue-900/70 bg-blue-50/50 dark:bg-blue-950/25 p-3 sm:p-4 space-y-1 min-w-0">
                    <span className="text-[10px] sm:text-[11px] font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400 leading-tight block">
                      Separadores ativos
                    </span>
                    <div className="text-xl sm:text-3xl font-extrabold text-blue-700 dark:text-blue-400 font-['JetBrains_Mono',monospace] tabular-nums">
                      {orderStats.bySeparator.length}
                    </div>
                    <div className="text-[10px] sm:text-[11px] text-blue-700/80 dark:text-blue-300/80 leading-tight">
                      {orderStats.bySeparator.length === 1
                        ? 'separador com pedidos'
                        : 'separadores com pedidos'}
                    </div>
                  </div>
                </div>

                {/* Proportion Stacked Bar */}
                <div className="rounded-xl border border-slate-200 dark:border-slate-800 p-4 space-y-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <h2 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                      Distribuição: Separados vs Sem separador
                    </h2>
                    <span className="text-[11px] font-['JetBrains_Mono',monospace] tabular-nums text-slate-500 dark:text-slate-400">
                      {orderStats.separatedCount} de {orderStats.totalTracked} pedido(s)
                    </span>
                  </div>

                  <div className="h-3.5 w-full rounded-full overflow-hidden bg-slate-200 dark:bg-slate-800 flex">
                    {orderStats.totalTracked > 0 && (
                      <>
                        <div
                          className="h-full bg-emerald-500 transition-all duration-300"
                          style={{ width: `${orderStats.separatedPctNum}%` }}
                          title={`Separados: ${orderStats.separatedCount} (${orderStats.separatedPct})`}
                        />
                        <div
                          className="h-full bg-amber-400 transition-all duration-300"
                          style={{ width: `${orderStats.withoutSepPctNum}%` }}
                          title={`Sem separador: ${orderStats.withoutSepCount} (${orderStats.withoutSepPct})`}
                        />
                      </>
                    )}
                  </div>

                  <div className="flex flex-wrap items-center gap-x-5 gap-y-1.5 text-xs">
                    <button
                      type="button"
                      onClick={() => setRowFilter('filled')}
                      className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:text-emerald-700 dark:hover:text-emerald-400 font-semibold cursor-pointer"
                    >
                      <span className="w-2.5 h-2.5 rounded-full bg-emerald-500 shrink-0" />
                      <span className="tabular-nums">
                        Separados: {orderStats.separatedPct} ({orderStats.separatedCount})
                      </span>
                    </button>
                    <button
                      type="button"
                      onClick={() => setRowFilter('pending_sep')}
                      className="inline-flex items-center gap-2 text-slate-700 dark:text-slate-200 hover:text-amber-700 dark:hover:text-amber-400 font-semibold cursor-pointer"
                    >
                      <span className="w-2.5 h-2.5 rounded-full bg-amber-400 shrink-0" />
                      <span className="tabular-nums">
                        Sem separador: {orderStats.withoutSepPct} ({orderStats.withoutSepCount})
                      </span>
                    </button>
                  </div>
                </div>

                {/* Orders by Separator Breakdown */}
                <div className="space-y-3">
                  <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-2">
                    <h2 className="text-xs font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                      Pedidos separados por separador
                    </h2>
                    <span className="text-[11px] text-slate-500 dark:text-slate-400">
                      Toque em um nome para filtrar na lista
                    </span>
                  </div>

                  {filteredStatsBySeparator.length === 0 ? (
                    <div className="py-10 px-4 rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-center space-y-1">
                      <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                        {searchTerm.trim()
                          ? 'Nenhum separador encontrado para a busca.'
                          : 'Nenhum pedido separado ainda hoje.'}
                      </p>
                      <p className="text-xs text-slate-500 dark:text-slate-400">
                        Assim que um separador for preenchido na planilha, os números serão atualizados automaticamente aqui.
                      </p>
                    </div>
                  ) : (
                    <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                      {filteredStatsBySeparator.map(item => {
                        const sepColor = getSeparatorColor(item.name);
                        const pctSepLabel = formatPct(item.count, orderStats.separatedCount);
                        const pctTotalLabel = formatPct(item.count, orderStats.totalTracked);
                        return (
                          <button
                            key={item.name}
                            type="button"
                            onClick={() => {
                              setSearchTerm(item.name);
                              setRowFilter('filled');
                            }}
                            className="w-full px-3 sm:px-4 py-3 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition text-left space-y-2 cursor-pointer"
                          >
                            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-1 sm:gap-3">
                              <div className="flex items-center gap-2 min-w-0">
                                <span
                                  className={`w-2.5 h-2.5 rounded-full shrink-0 ${sepColor?.dot || 'bg-blue-600'}`}
                                  aria-hidden="true"
                                />
                                <span
                                  className={`text-xs sm:text-sm font-bold uppercase truncate ${
                                    sepColor?.text || 'text-slate-900 dark:text-slate-100'
                                  }`}
                                >
                                  {item.name}
                                </span>
                                {item.priorityCount > 0 && (
                                  <span className="text-[10px] font-bold text-red-600 dark:text-red-400 whitespace-nowrap tabular-nums shrink-0">
                                    · {item.priorityCount} prio.
                                  </span>
                                )}
                              </div>

                              <div className="flex flex-wrap items-baseline gap-x-1.5 gap-y-0.5 shrink-0 font-['JetBrains_Mono',monospace] tabular-nums pl-4 sm:pl-0">
                                <span className="text-sm font-extrabold text-slate-900 dark:text-white">
                                  {item.count}
                                </span>
                                <span className="text-[10px] sm:text-[11px] font-semibold text-slate-500 dark:text-slate-400">
                                  {item.count === 1 ? 'pedido' : 'pedidos'} ({pctSepLabel} sep. · {pctTotalLabel} total)
                                </span>
                              </div>
                            </div>

                            <div className="h-2 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                              <div
                                className={`h-full rounded-full transition-all duration-300 ${
                                  sepColor?.dot || 'bg-blue-600'
                                }`}
                                style={{ width: `${Math.max(item.pctOfSeparated, 2)}%` }}
                              />
                            </div>
                          </button>
                        );
                      })}
                    </div>
                  )}
                </div>
              </div>
            ) : filteredRows.length === 0 ? (
              <div className="py-14 px-4 text-center space-y-2">
                <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                  Nenhuma linha encontrada com o filtro atual.
                </p>
                <button
                  type="button"
                  onClick={() => {
                    setSearchTerm('');
                    setRowFilter('all');
                  }}
                  className="h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold text-blue-600 dark:text-blue-400 hover:bg-slate-50 dark:hover:bg-slate-700 cursor-pointer"
                >
                  Mostrar todas as 60 linhas
                </button>
              </div>
            ) : (
              <>
                {/* Compact Mobile List for Public View (zero horizontal scrolling) */}
                {!isAdmin && (
                  <div className="md:hidden">
                    <div
                      role="row"
                      className="flex items-stretch bg-slate-50 dark:bg-slate-950 border-b-2 border-slate-300 dark:border-slate-700 text-[8.5px] font-extrabold uppercase tracking-wide text-slate-700 dark:text-slate-200 select-none"
                    >
                      <div className="w-[26px] py-2 px-0.5 text-center border-r border-slate-200 dark:border-slate-800 shrink-0 flex items-center justify-center">
                        PED.
                      </div>
                      <div className="w-[58px] py-2 px-0.5 text-center border-r border-slate-200 dark:border-slate-800 shrink-0 flex items-center justify-center">
                        CÓDIGO
                      </div>
                      <div className="flex-1 min-w-0 py-2 px-1.5 text-left border-r border-slate-200 dark:border-slate-800 flex items-center">
                        CLIENTE:
                      </div>
                      <div
                        className="w-[24px] py-2 px-0.5 text-center border-r border-slate-200 dark:border-slate-800 shrink-0 flex items-center justify-center"
                        title="Status de separação"
                        aria-label="Status de separação"
                      >
                        <Check className="w-3 h-3 text-slate-400 dark:text-slate-500 stroke-[2.5]" />
                      </div>
                      <div className="w-[104px] py-2 px-1.5 text-left shrink-0 flex items-center">
                        <span className="truncate">SEPARADOR:</span>
                      </div>
                    </div>

                    <div className="divide-y divide-slate-200/90 dark:divide-slate-800">
                    {filteredRows.map(({ row, index }) => {
                      const isZebra = index % 2 === 0;
                      const isPriority = Boolean(row.prioridade);
                      const hasCliente = Boolean(row.cliente.trim());
                      const hasSeparador = Boolean(row.separador.trim());
                      const isSeparado = Boolean((hasCliente || hasSeparador) && row.separado);
                      const isDigitando = Boolean(hasCliente && row.digitando && !isSeparado);
                      const isInSeparation = Boolean(hasSeparador && !row.separado);
                      const pendingReq = !hasSeparador ? pendingRequestByPedido.get(row.pedido) || null : null;
                      const queueSlot =
                        !hasSeparador && !pendingReq && !isDigitando
                          ? preSeparatorQueueByRowIndex.get(index) || null
                          : null;
                      const canPublicRequest = Boolean(hasCliente && !row.separador.trim() && !isDigitando);
                      const obsText = String(row.obs ?? '').trim();
                      const sepColor = getSeparatorColor(row.separador);
                      const queueColor = queueSlot ? getSeparatorColor(queueSlot.separador) : null;
                      const reqColor = pendingReq ? getSeparatorColor(pendingReq.separador) : null;
                      const isRequestingRow = requestingPedido === row.pedido;
                      const shortageNote = hasCliente ? shortageNoteByPedido.get(row.pedido) || null : null;
                      const maxClienteLen = isAdmin
                        ? MAX_CLIENTE_DISPLAY_LENGTH_ADMIN
                        : MAX_CLIENTE_DISPLAY_LENGTH;
                      const splitCliente = hasCliente ? splitClienteCodeAndName(row.cliente) : null;
                      const clienteNameRaw = splitCliente?.hasCode ? splitCliente.name : row.cliente;
                      const displayClienteName = hasCliente
                        ? formatClienteDisplay(
                            clienteNameRaw,
                            maxClienteLen,
                            clientDuplicateSeqs[index] || 0
                          )
                        : '';

                      return (
                        <div
                          key={`mobile-${row.pedido}`}
                          className={`flex items-stretch min-h-[34px] transition-colors ${
                            isDigitando
                              ? 'bg-orange-50/70 dark:bg-orange-950/20 border-l-[3px] border-l-orange-500/80'
                              : isPriority
                              ? 'bg-red-50/85 dark:bg-red-950/35 border-l-[3px] border-l-red-600'
                              : pendingReq
                              ? 'bg-amber-50/60 dark:bg-amber-950/20 border-l-[3px] border-l-amber-400'
                              : isZebra
                              ? 'bg-slate-50/90 dark:bg-slate-800/40'
                              : 'bg-white dark:bg-slate-900'
                          }`}
                        >
                          <div
                            className={`w-[26px] py-1 px-0.5 border-r border-slate-200/80 dark:border-slate-800/80 flex items-center justify-center text-center font-['JetBrains_Mono',monospace] tabular-nums font-bold text-[10px] shrink-0 select-none ${
                              isDigitando
                                ? 'text-orange-600 dark:text-orange-400 opacity-70'
                                : isPriority
                                ? 'text-red-600 dark:text-red-400'
                                : pendingReq
                                ? 'text-amber-700 dark:text-amber-300'
                                : 'text-slate-500 dark:text-slate-400'
                            }`}
                          >
                            {row.pedido}
                          </div>

                          <div className="w-[58px] py-1 px-0.5 border-r border-slate-200/80 dark:border-slate-800/80 flex items-center justify-center text-center shrink-0">
                            {hasCliente && splitCliente?.hasCode ? (
                              <button
                                type="button"
                                onClick={() => handleOpenShortageModal(row.pedido, row.cliente)}
                                title={
                                  shortageNote
                                    ? 'Observação de falta registrada — clique para editar'
                                    : 'Clique no código para informar falta de itens'
                                }
                                aria-label={`Informar falta de itens no pedido ${row.pedido}`}
                                className={`inline-flex items-center justify-center gap-0.5 max-w-full rounded px-0.5 py-0.5 font-['JetBrains_Mono',monospace] tabular-nums text-[9px] font-bold underline decoration-dotted underline-offset-2 transition cursor-pointer ${
                                  shortageNote
                                    ? 'bg-amber-100/90 dark:bg-amber-950/70 text-amber-900 dark:text-amber-200 decoration-amber-500'
                                    : isDigitando
                                    ? 'text-orange-600 dark:text-orange-400 opacity-70 decoration-orange-400 hover:bg-orange-100/70 dark:hover:bg-orange-950/50'
                                    : isPriority
                                    ? 'text-red-600 dark:text-red-400 decoration-red-400 hover:bg-red-100/70 dark:hover:bg-red-950/60'
                                    : 'text-slate-800 dark:text-slate-100 decoration-slate-400 hover:bg-blue-100/80 dark:hover:bg-blue-950/60 hover:text-blue-700 dark:hover:text-blue-300'
                                }`}
                              >
                                <span className="truncate">{splitCliente.code}</span>
                                {shortageNote && (
                                  <MessageSquareWarning className="w-2.5 h-2.5 text-amber-600 dark:text-amber-400 shrink-0" />
                                )}
                              </button>
                            ) : hasCliente && shortageNote ? (
                              <button
                                type="button"
                                onClick={() => handleOpenShortageModal(row.pedido, row.cliente)}
                                title="Observação de falta registrada — clique para editar"
                                aria-label={`Editar observação de falta do pedido ${row.pedido}`}
                                className="inline-flex items-center justify-center w-4 h-4 rounded bg-amber-100/90 dark:bg-amber-950/70 text-amber-600 dark:text-amber-400 ring-1 ring-amber-300/80 dark:ring-amber-700/80 cursor-pointer"
                              >
                                <MessageSquareWarning className="w-2.5 h-2.5" />
                              </button>
                            ) : (
                              <span className="text-[9.5px] text-slate-300 dark:text-slate-700 select-none">
                                —
                              </span>
                            )}
                          </div>

                          <div className="min-w-0 flex-1 py-1 px-1.5 border-r border-slate-200/80 dark:border-slate-800/80 flex flex-col justify-center gap-0.5">
                            <span
                              title={
                                hasCliente &&
                                (clienteNameRaw.length > maxClienteLen ||
                                  (clientDuplicateSeqs[index] || 0) > 0)
                                  ? row.cliente
                                  : undefined
                              }
                              className={`block text-[9.5px] uppercase leading-tight break-words min-w-0 ${
                                !hasCliente
                                  ? 'text-slate-300 dark:text-slate-700 font-medium'
                                  : isDigitando
                                  ? 'font-bold text-orange-600 dark:text-orange-400 opacity-70'
                                  : isPriority
                                  ? 'font-extrabold text-red-600 dark:text-red-400'
                                  : 'font-bold text-slate-900 dark:text-slate-100'
                              }`}
                            >
                              {hasCliente && splitCliente ? (
                                splitCliente.hasCode ? (
                                  <span className="block break-words">{displayClienteName}</span>
                                ) : (
                                  <button
                                    type="button"
                                    onClick={() => handleOpenShortageModal(row.pedido, row.cliente)}
                                    title={
                                      shortageNote
                                        ? 'Observação de falta registrada — clique para editar'
                                        : 'Clique para informar falta de itens'
                                    }
                                    className="inline-flex items-center gap-1 text-left uppercase underline decoration-dotted underline-offset-2 hover:text-blue-700 dark:hover:text-blue-300 cursor-pointer max-w-full"
                                  >
                                    <span className="break-words">{displayClienteName}</span>
                                  </button>
                                )
                              ) : (
                                '—'
                              )}
                            </span>

                            {(obsText || isPriority) && (
                              <div className="flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[8.5px] leading-tight">
                                {isPriority && (
                                  <span className="font-black uppercase tracking-wider text-red-600 dark:text-red-400 shrink-0">
                                    PRIO.
                                  </span>
                                )}
                                {obsText && (
                                  <span className="font-medium uppercase text-slate-600 dark:text-slate-300 break-words">
                                    {obsText}
                                  </span>
                                )}
                              </div>
                            )}
                          </div>

                          <div className="w-[24px] py-1 px-0.5 border-r border-slate-200/80 dark:border-slate-800/80 flex items-center justify-center shrink-0">
                            {isSeparado ? (
                              <span
                                title={row.separador ? `Separado: ${row.separador}` : 'Pedido separado'}
                                aria-label="Pedido separado"
                                className="inline-flex items-center justify-center w-3.5 h-3.5 rounded-full bg-emerald-500 text-white shrink-0"
                              >
                                <Check className="w-2 h-2 stroke-[3]" />
                              </span>
                            ) : isInSeparation ? (
                              <span
                                title={`Em separação: ${row.separador}`}
                                aria-label="Pedido em separação"
                                className="inline-flex items-center justify-center w-3.5 h-3.5 rounded-full bg-amber-500 text-white shrink-0"
                              >
                                <Loader2 className="w-2 h-2 motion-safe:animate-spin stroke-[2.75]" />
                              </span>
                            ) : pendingReq ? (
                              <span
                                title={`Pendente: ${pendingReq.separador} (aguardando ADM)`}
                                aria-label="Solicitação de separação pendente"
                                className="inline-flex items-center justify-center w-3.5 h-3.5 rounded-full bg-amber-500 text-white shrink-0"
                              >
                                <Clock className="w-2 h-2 stroke-[2.5]" />
                              </span>
                            ) : isDigitando ? (
                              <span
                                title="Pedido em digitação (aguardando ADM liberar)"
                                aria-label="Pedido em digitação"
                                className="inline-flex items-center justify-center w-3.5 h-3.5 rounded-full bg-orange-500/80 text-white shrink-0"
                              >
                                <Keyboard className="w-2 h-2 stroke-[2.5]" />
                              </span>
                            ) : null}
                          </div>

                          <div className="w-[104px] py-1 px-1.5 flex items-center justify-start text-left shrink-0 min-w-0">
                            {isDigitando && !row.separador.trim() ? (
                              <span
                                title="Pedido em digitação — bloqueado para separação até o ADM liberar"
                                className="h-6 max-w-full px-1 rounded-md border border-dashed border-orange-300 dark:border-orange-700/80 bg-orange-50/80 dark:bg-orange-950/35 text-[8px] font-bold uppercase text-orange-600 dark:text-orange-400 opacity-75 inline-flex items-center gap-1 select-none"
                              >
                                <Keyboard className="w-2.5 h-2.5 shrink-0" />
                                <span className="truncate">Em digitação</span>
                              </span>
                            ) : canPublicRequest ? (
                              <button
                                type="button"
                                data-sep-toggle={index}
                                disabled={isRequestingRow}
                                onClick={e => {
                                  if (openSepPicker?.index === index) {
                                    setOpenSepPicker(null);
                                  } else {
                                    openSeparatorDropdown(index, e.currentTarget);
                                  }
                                }}
                                aria-label={
                                  pendingReq
                                    ? `Solicitação pendente para pedido ${row.pedido}: ${pendingReq.separador}`
                                    : queueSlot
                                    ? `Pré-separador da fila (${queueSlot.position}º livre): ${queueSlot.separador}. Clique para solicitar separação para pedido ${row.pedido}`
                                    : `Solicitar separação para pedido ${row.pedido}`
                                }
                                title={
                                  queueSlot && !pendingReq
                                    ? `Pré-separador da fila (${queueSlot.position}º livre): ${queueSlot.separador}`
                                    : undefined
                                }
                                className={`h-6 w-full px-1 rounded-md border text-[9px] text-left inline-flex items-center justify-between gap-1 transition cursor-pointer disabled:opacity-70 ${
                                  pendingReq
                                    ? 'border-amber-300 dark:border-amber-700 bg-amber-100/80 dark:bg-amber-950/50 text-amber-800 dark:text-amber-200 font-extrabold uppercase'
                                    : openSepPicker?.index === index
                                    ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 font-semibold'
                                    : queueSlot
                                    ? 'border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 font-bold uppercase'
                                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 font-semibold hover:border-blue-300'
                                }`}
                              >
                                {pendingReq ? (
                                  <span className="inline-flex items-center gap-0.5 min-w-0">
                                    <Clock className="w-2.5 h-2.5 text-amber-600 dark:text-amber-400 shrink-0" />
                                    <span className={`truncate ${reqColor?.text || ''}`}>
                                      {pendingReq.separador}
                                    </span>
                                  </span>
                                ) : queueSlot ? (
                                  <span
                                    className={`inline-flex items-center gap-0.5 min-w-0 opacity-70 ${
                                      queueColor?.text || 'text-slate-600 dark:text-slate-400'
                                    }`}
                                  >
                                    <span className="font-['JetBrains_Mono',monospace] text-[8px] font-black shrink-0">
                                      {queueSlot.position}º
                                    </span>
                                    <span className="truncate">{queueSlot.separador}</span>
                                  </span>
                                ) : (
                                  <span className="truncate">
                                    {isRequestingRow ? 'Enviando...' : 'Solicitar'}
                                  </span>
                                )}
                                {isRequestingRow ? (
                                  <Loader2 className="w-2.5 h-2.5 animate-spin text-blue-600 dark:text-blue-400 shrink-0" />
                                ) : (
                                  <ChevronDown
                                    className={`w-2.5 h-2.5 shrink-0 transition-transform ${
                                      pendingReq ? 'text-amber-600 dark:text-amber-400' : 'text-slate-400'
                                    } ${openSepPicker?.index === index ? 'rotate-180' : ''}`}
                                  />
                                )}
                              </button>
                            ) : row.separador.trim() ? (
                              <span
                                title={row.separador}
                                className={`block w-full truncate text-left text-[9.5px] leading-tight uppercase ${
                                  sepColor
                                    ? `${sepColor.text} font-extrabold`
                                    : 'text-slate-800 dark:text-slate-200 font-bold'
                                }`}
                              >
                                {row.separador}
                              </span>
                            ) : queueSlot ? (
                              <span
                                title={`Pré-separador da fila (${queueSlot.position}º livre): ${queueSlot.separador}`}
                                className={`inline-flex items-center gap-0.5 max-w-full px-1 py-0.5 rounded border border-dashed border-current/35 text-[8.5px] font-extrabold uppercase opacity-70 ${
                                  queueColor?.text || 'text-slate-600 dark:text-slate-400'
                                }`}
                              >
                                <span className="font-['JetBrains_Mono',monospace] text-[8px] font-black shrink-0">
                                  {queueSlot.position}º
                                </span>
                                <span className="truncate">{queueSlot.separador}</span>
                              </span>
                            ) : null}
                          </div>
                        </div>
                      );
                    })}
                    </div>
                  </div>
                )}

                <div
                  className={
                    isAdmin
                      ? 'w-full overflow-x-auto overflow-y-hidden no-scrollbar overscroll-y-auto'
                      : 'hidden md:block w-full overflow-x-auto overflow-y-hidden no-scrollbar overscroll-y-auto'
                  }
                >
                <table className="w-full min-w-[740px] table-fixed border-collapse text-left">
                  <colgroup>
                    <col className={isAdmin ? 'w-[42px] sm:w-[48px]' : 'w-[52px] sm:w-[64px]'} />
                    <col className={isAdmin ? 'w-[80px] sm:w-[90px]' : 'w-[98px] sm:w-[108px]'} />
                    <col />
                    <col className={isAdmin ? 'w-[28px] sm:w-[32px]' : 'w-[38px] sm:w-[42px]'} />
                    <col className={isAdmin ? 'w-[19%] sm:w-[18%]' : 'w-[22%] sm:w-[20%]'} />
                    <col className={isAdmin ? 'w-[25%] sm:w-[24%]' : 'w-[26%] sm:w-[25%]'} />
                  </colgroup>
                  <thead>
                    <tr
                      className={`bg-slate-50 dark:bg-slate-950 border-b-2 border-slate-300 dark:border-slate-700 font-extrabold uppercase tracking-wider text-slate-700 dark:text-slate-200 ${
                        isAdmin ? 'text-[10px]' : 'text-[11px]'
                      }`}
                    >
                      <th
                        className={`${
                          isAdmin ? 'py-1.5 px-1' : 'py-2.5 px-2'
                        } text-center border-r border-slate-200 dark:border-slate-800`}
                      >
                        {isAdmin ? 'PED.' : 'PEDIDO'}
                      </th>
                      <th
                        className={`${
                          isAdmin ? 'py-1.5 px-1' : 'py-2.5 px-2'
                        } text-center border-r border-slate-200 dark:border-slate-800`}
                      >
                        CÓDIGO
                      </th>
                      <th
                        className={`${
                          isAdmin ? 'py-1.5 px-2' : 'py-2.5 px-3'
                        } border-r border-slate-200 dark:border-slate-800`}
                      >
                        CLIENTE:
                      </th>
                      <th
                        className={`${
                          isAdmin ? 'py-1.5 px-0.5' : 'py-2.5 px-1'
                        } text-center border-r border-slate-200 dark:border-slate-800`}
                        title="Status de separação"
                        aria-label="Status de separação"
                      >
                        <Check
                          className={`${
                            isAdmin ? 'w-3 h-3' : 'w-3.5 h-3.5'
                          } mx-auto text-slate-400 dark:text-slate-500 stroke-[2.5]`}
                        />
                      </th>
                      <th
                        className={`${
                          isAdmin ? 'py-1.5 px-2' : 'py-2.5 px-3'
                        } border-r border-slate-200 dark:border-slate-800`}
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span>SEPARADOR:</span>
                          {isAdmin && (
                            <button
                              type="button"
                              onClick={() => handleOpenSeparatorsModal(null)}
                              title="Criar ou gerenciar nomes de separadores"
                              aria-label="Criar ou gerenciar separadores"
                              className="h-5 px-1.5 rounded border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/60 hover:bg-blue-100 dark:hover:bg-blue-900/60 text-blue-700 dark:text-blue-300 text-[9.5px] font-bold normal-case tracking-normal inline-flex items-center gap-0.5 whitespace-nowrap shrink-0 transition cursor-pointer"
                            >
                              <Plus className="w-2.5 h-2.5 stroke-[2.5]" />
                              <span className="hidden sm:inline">Novo</span>
                            </button>
                          )}
                        </div>
                      </th>
                      <th className={isAdmin ? 'py-1.5 pl-2 pr-0' : 'py-2.5 pl-3 pr-0'}>
                        <div className="flex items-center justify-between gap-1 h-full">
                          <span className="truncate">OBS:</span>
                          <div className="flex items-center shrink-0">
                            <span
                              className={`${
                                isAdmin ? 'w-7' : 'w-10'
                              } text-center text-[9px] font-black text-emerald-600 dark:text-emerald-400 tracking-wider border-l border-slate-200 dark:border-slate-800`}
                              title="Marque a caixa para confirmar o pedido como separado (exibe ícone verde)"
                            >
                              SEP.
                            </span>
                            <span
                              className={`${
                                isAdmin ? 'w-7' : 'w-10'
                              } text-center text-[9px] font-black text-red-600 dark:text-red-400 tracking-wider border-l border-slate-200 dark:border-slate-800`}
                              title="Marque a caixa para destacar o cliente em vermelho como prioridade"
                            >
                              PRIO.
                            </span>
                          </div>
                        </div>
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRows.map(({ row, index }) => {
                      const isZebra = index % 2 === 0;
                      const isPriority = Boolean(row.prioridade);
                      const hasRowContent = Boolean(
                        row.cliente.trim() || row.separador.trim() || String(row.obs ?? '').trim()
                      );
                      const hasSeparador = Boolean(row.separador.trim());
                      const isSeparado = Boolean((row.cliente.trim() || hasSeparador) && row.separado);
                      const isDigitando = Boolean(row.cliente.trim() && row.digitando && !isSeparado);
                      const isInSeparation = Boolean(hasSeparador && !row.separado);
                      const pendingReq = !hasSeparador ? pendingRequestByPedido.get(row.pedido) || null : null;
                      const queueSlot =
                        !hasSeparador && !pendingReq && !isDigitando
                          ? preSeparatorQueueByRowIndex.get(index) || null
                          : null;
                      const canPublicRequest = Boolean(
                        !isAdmin && row.cliente.trim() && !row.separador.trim() && !isDigitando
                      );
                      return (
                        <tr
                          key={row.pedido}
                          className={`group border-b border-slate-200/90 dark:border-slate-800 last:border-b-0 ${
                            isDigitando
                              ? 'bg-orange-50/70 dark:bg-orange-950/20 hover:bg-orange-50 dark:hover:bg-orange-950/35'
                              : isPriority
                              ? 'bg-red-50/85 dark:bg-red-950/35 hover:bg-red-50 dark:hover:bg-red-950/50'
                              : pendingReq
                              ? 'bg-amber-50/55 dark:bg-amber-950/20 hover:bg-amber-50/90 dark:hover:bg-amber-950/35'
                              : isZebra
                              ? 'bg-slate-100/80 dark:bg-slate-800/45 hover:bg-blue-50/60 dark:hover:bg-blue-950/25'
                              : 'bg-white dark:bg-slate-900 hover:bg-blue-50/60 dark:hover:bg-blue-950/25'
                          }`}
                        >
                          <td
                            className={`${
                              isAdmin ? 'h-[26px] px-1 text-[10.5px] leading-none' : 'h-10 px-2 text-xs'
                            } text-center border-r border-slate-200/90 dark:border-slate-800 font-['JetBrains_Mono',monospace] tabular-nums font-bold select-none ${
                              isDigitando
                                ? 'text-orange-600 dark:text-orange-400 opacity-70 border-l-4 border-l-orange-500/80'
                                : isPriority
                                ? 'text-red-600 dark:text-red-400 border-l-4 border-l-red-600'
                                : pendingReq
                                ? 'text-amber-700 dark:text-amber-300 border-l-4 border-l-amber-400'
                                : 'text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            {row.pedido}
                          </td>

                          {(() => {
                            const hasCliente = Boolean(row.cliente.trim());
                            const shortageNote = hasCliente
                              ? shortageNoteByPedido.get(row.pedido) || null
                              : null;
                            const maxClienteLen = isAdmin
                              ? MAX_CLIENTE_DISPLAY_LENGTH_ADMIN
                              : MAX_CLIENTE_DISPLAY_LENGTH;
                            const splitCliente = hasCliente
                              ? splitClienteCodeAndName(row.cliente)
                              : null;
                            const clienteNameRaw = splitCliente?.hasCode
                              ? splitCliente.name
                              : row.cliente;
                            const displayClienteName = hasCliente
                              ? formatClienteDisplay(
                                  clienteNameRaw,
                                  maxClienteLen,
                                  clientDuplicateSeqs[index] || 0
                                )
                              : '';

                            return (
                              <>
                                <td
                                  onClick={
                                    isAdmin &&
                                    focusedCodeRowIndex !== index &&
                                    !(hasCliente && shortageNote)
                                      ? () => focusCodeRow(index)
                                      : undefined
                                  }
                                  title={
                                    isAdmin &&
                                    focusedCodeRowIndex !== index &&
                                    !(hasCliente && shortageNote)
                                      ? 'Clique para digitar o código e preencher cliente automaticamente'
                                      : undefined
                                  }
                                  className={`${
                                    isAdmin ? 'h-[26px] text-[10.5px] leading-none' : 'h-10 text-xs'
                                  } p-0 text-center align-middle border-r border-slate-200/90 dark:border-slate-800 font-['JetBrains_Mono',monospace] tabular-nums font-bold ${
                                    isAdmin &&
                                    focusedCodeRowIndex !== index &&
                                    !(hasCliente && shortageNote)
                                      ? 'cursor-text hover:bg-blue-50/80 dark:hover:bg-blue-950/35 transition-colors'
                                      : ''
                                  } ${
                                    isDigitando
                                      ? 'text-orange-600 dark:text-orange-400 opacity-70'
                                      : isPriority
                                      ? 'text-red-600 dark:text-red-400'
                                      : 'text-slate-800 dark:text-slate-200'
                                  }`}
                                >
                                  {isAdmin && focusedCodeRowIndex === index ? (
                                    <input
                                      ref={el => {
                                        codeInputRefs.current[index] = el;
                                      }}
                                      autoFocus
                                      type="text"
                                      inputMode="search"
                                      autoComplete="off"
                                      aria-label={`Código do cliente pedido ${row.pedido}`}
                                      value={codeDraft}
                                      onFocus={e => updateCodePickerPosition(index, e.currentTarget)}
                                      onChange={e => handleCodeInputChange(index, e.target.value)}
                                      onBlur={() => handleCodeInputBlur(index)}
                                      onKeyDown={e => handleCodeInputKeyDown(e, index)}
                                      placeholder="Código..."
                                      className={`w-full h-[26px] px-1 text-center font-['JetBrains_Mono',monospace] tabular-nums text-[10.5px] font-bold uppercase bg-blue-50/80 dark:bg-blue-950/50 placeholder:normal-case placeholder:font-normal placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none ring-1 ring-inset ring-blue-500/70 leading-none ${
                                        isPriority
                                          ? 'text-red-600 dark:text-red-400'
                                          : 'text-slate-900 dark:text-slate-100'
                                      }`}
                                    />
                                  ) : isAdmin ? (
                                    hasCliente && splitCliente?.hasCode ? (
                                      shortageNote ? (
                                        <button
                                          type="button"
                                          tabIndex={-1}
                                          onClick={e => {
                                            e.stopPropagation();
                                            handleOpenShortageModal(row.pedido, row.cliente);
                                          }}
                                          title={`Observação dos separadores disponível: ${shortageNote.note}`}
                                          aria-label={`Ver observação do pedido ${row.pedido}`}
                                          className="inline-flex items-center justify-center gap-0.5 rounded px-1 py-0 max-w-full transition cursor-pointer bg-amber-100 dark:bg-amber-950/80 text-amber-900 dark:text-amber-200 ring-1 ring-amber-300/80 dark:ring-amber-700/80 hover:bg-amber-200/80 dark:hover:bg-amber-900/70 leading-tight"
                                        >
                                          <span className="truncate">{splitCliente.code}</span>
                                          <span className="relative inline-flex items-center justify-center shrink-0">
                                            <MessageSquareWarning className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                                            <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-rose-500" />
                                          </span>
                                        </button>
                                      ) : (
                                        <button
                                          type="button"
                                          tabIndex={-1}
                                          onClick={e => {
                                            e.stopPropagation();
                                            focusCodeRow(index);
                                          }}
                                          title="Clique para editar ou buscar cliente pelo código"
                                          aria-label={`Editar código do pedido ${row.pedido}`}
                                          className="inline-flex items-center justify-center rounded px-1 py-0 max-w-full transition cursor-text hover:bg-blue-100/80 dark:hover:bg-blue-950/60 hover:text-blue-700 dark:hover:text-blue-300 leading-tight"
                                        >
                                          <span className="truncate">{splitCliente.code}</span>
                                        </button>
                                      )
                                    ) : hasCliente && shortageNote ? (
                                      <button
                                        type="button"
                                        tabIndex={-1}
                                        onClick={e => {
                                          e.stopPropagation();
                                          handleOpenShortageModal(row.pedido, row.cliente);
                                        }}
                                        title={`Observação dos separadores disponível: ${shortageNote.note}`}
                                        aria-label={`Ver observação do pedido ${row.pedido}`}
                                        className="relative inline-flex items-center justify-center w-5 h-5 rounded bg-amber-100 dark:bg-amber-950/80 text-amber-600 dark:text-amber-400 ring-1 ring-amber-300/80 dark:ring-amber-700/80 hover:bg-amber-200/80 cursor-pointer"
                                      >
                                        <MessageSquareWarning className="w-3 h-3" />
                                        <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-rose-500" />
                                      </button>
                                    ) : (
                                      <span className="text-[9.5px] font-sans font-semibold text-slate-400 dark:text-slate-500 opacity-0 group-hover:opacity-75 transition-opacity select-none">
                                        + Código
                                      </span>
                                    )
                                  ) : hasCliente && splitCliente?.hasCode ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleOpenShortageModal(row.pedido, row.cliente)
                                      }
                                      title={
                                        shortageNote
                                          ? 'Observação de falta registrada — clique para editar'
                                          : 'Clique no código para informar falta de itens'
                                      }
                                      aria-label={`Informar falta de itens no pedido ${row.pedido}`}
                                      className={`inline-flex items-center justify-center gap-1 rounded px-1.5 py-0.5 max-w-full underline decoration-dotted underline-offset-2 transition cursor-pointer ${
                                        shortageNote
                                          ? 'bg-amber-100/90 dark:bg-amber-950/70 text-amber-900 dark:text-amber-200 decoration-amber-500'
                                          : 'hover:bg-blue-100/80 dark:hover:bg-blue-950/60 hover:text-blue-700 dark:hover:text-blue-300 decoration-slate-400'
                                      }`}
                                    >
                                      <span className="truncate">{splitCliente.code}</span>
                                      {shortageNote && (
                                        <MessageSquareWarning className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                                      )}
                                    </button>
                                  ) : hasCliente && shortageNote ? (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        handleOpenShortageModal(row.pedido, row.cliente)
                                      }
                                      title="Observação de falta registrada — clique para editar"
                                      aria-label={`Editar observação de falta do pedido ${row.pedido}`}
                                      className="inline-flex items-center justify-center w-6 h-6 rounded bg-amber-100/90 dark:bg-amber-950/70 text-amber-600 dark:text-amber-400 ring-1 ring-amber-300/80 dark:ring-amber-700/80 cursor-pointer"
                                    >
                                      <MessageSquareWarning className="w-3.5 h-3.5" />
                                    </button>
                                  ) : null}
                                </td>

                                <td className={`${isAdmin ? 'h-[26px]' : 'h-10'} p-0 border-r border-slate-200/90 dark:border-slate-800`}>
                                  {isAdmin && focusedClientRowIndex === index ? (
                                    <div className="relative flex items-center h-[26px] w-full">
                                      <input
                                        ref={el => {
                                          clientInputRefs.current[index] = el;
                                        }}
                                        autoFocus
                                        type="text"
                                        list="controle-pedidos-clientes-list"
                                        aria-label={`Cliente pedido ${row.pedido}`}
                                        value={row.cliente}
                                        onBlur={() => {
                                          setFocusedClientRowIndex(prev =>
                                            prev === index ? null : prev
                                          );
                                          const currentRow = latestDataRef.current.rows[index];
                                          if (
                                            currentRow &&
                                            currentRow.cliente.trim() &&
                                            !currentRow.separador.trim() &&
                                            !currentRow.digitando
                                          ) {
                                            runAutoQueueAssign(latestDataRef.current.rows, {
                                              immediate: true
                                            });
                                          } else if (pendingOpsRef.current.length > 0) {
                                            void flushPendingOps(false);
                                          }
                                        }}
                                        onChange={e =>
                                          handleRowFieldChange(index, 'cliente', e.target.value)
                                        }
                                        onKeyDown={e => handleCellKeyDown(e, index, 'cliente')}
                                        placeholder="Código - Nome do cliente"
                                        className={`w-full h-[26px] pl-2 ${
                                          hasRowContent ? 'pr-8' : 'pr-2'
                                        } bg-transparent text-[11px] leading-none ${
                                          isDigitando
                                            ? 'font-bold text-orange-600 dark:text-orange-400 opacity-70'
                                            : isPriority
                                            ? 'font-extrabold text-red-600 dark:text-red-400'
                                            : 'font-bold text-slate-900 dark:text-slate-100'
                                        } uppercase placeholder:normal-case placeholder:font-normal placeholder:text-slate-400 outline-none focus:bg-blue-50/70 dark:focus:bg-blue-950/40 focus:ring-1 focus:ring-inset focus:ring-blue-500/60 transition`}
                                      />
                                      {hasRowContent && (
                                        <button
                                          type="button"
                                          tabIndex={-1}
                                          onMouseDown={e => e.preventDefault()}
                                          onClick={() => handleClearRow(index)}
                                          title={`Excluir/limpar linha ${row.pedido} para adicionar outro manual`}
                                          aria-label={`Limpar linha ${row.pedido}`}
                                          className="absolute right-1 h-5 w-5 rounded inline-flex items-center justify-center text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer"
                                        >
                                          <Trash2 className="w-3 h-3" />
                                        </button>
                                      )}
                                    </div>
                                  ) : isAdmin ? (
                                    <div
                                      onClick={() => focusClientRow(index)}
                                      title={
                                        hasCliente &&
                                        (clienteNameRaw.length > maxClienteLen ||
                                          (clientDuplicateSeqs[index] || 0) > 0)
                                          ? row.cliente
                                          : undefined
                                      }
                                      className={`relative flex items-center h-[26px] w-full pl-2 ${
                                        hasRowContent ? 'pr-12' : 'pr-2'
                                      } min-w-0 text-[11px] leading-none uppercase cursor-text ${
                                        isDigitando
                                          ? 'font-bold text-orange-600 dark:text-orange-400 opacity-70'
                                          : isPriority
                                          ? 'font-extrabold text-red-600 dark:text-red-400'
                                          : 'font-bold text-slate-900 dark:text-slate-100'
                                      }`}
                                    >
                                      <span className="truncate">
                                        {hasCliente ? displayClienteName : ''}
                                      </span>
                                      {hasRowContent && (
                                        <div className="absolute right-1 flex items-center gap-0.5 z-10">
                                          <button
                                            type="button"
                                            tabIndex={-1}
                                            onClick={e => {
                                              e.stopPropagation();
                                              focusClientRow(index);
                                            }}
                                            title={`Editar cliente da linha ${row.pedido}`}
                                            aria-label={`Editar cliente da linha ${row.pedido}`}
                                            className="h-5 w-5 rounded inline-flex items-center justify-center text-slate-400 opacity-60 hover:opacity-100 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 transition cursor-pointer"
                                          >
                                            <Pencil className="w-2.5 h-2.5" />
                                          </button>
                                          <button
                                            type="button"
                                            onClick={e => {
                                              e.stopPropagation();
                                              handleClearRow(index);
                                            }}
                                            title={`Excluir/limpar linha ${row.pedido} para adicionar outro manual`}
                                            aria-label={`Limpar linha ${row.pedido}`}
                                            className="h-5 w-5 rounded inline-flex items-center justify-center text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer"
                                          >
                                            <Trash2 className="w-3 h-3" />
                                          </button>
                                        </div>
                                      )}
                                    </div>
                                  ) : (
                                    <div
                                      className={`h-10 px-2.5 flex items-center min-w-0 text-[11px] sm:text-xs uppercase ${
                                        isDigitando
                                          ? 'font-bold text-orange-600 dark:text-orange-400 opacity-70'
                                          : isPriority
                                          ? 'font-extrabold text-red-600 dark:text-red-400'
                                          : 'font-bold text-slate-900 dark:text-slate-100'
                                      }`}
                                      title={
                                        hasCliente &&
                                        (clienteNameRaw.length > maxClienteLen ||
                                          (clientDuplicateSeqs[index] || 0) > 0)
                                          ? row.cliente
                                          : undefined
                                      }
                                    >
                                      {hasCliente && splitCliente ? (
                                        splitCliente.hasCode ? (
                                          <span className="truncate">{displayClienteName}</span>
                                        ) : (
                                          <button
                                            type="button"
                                            onClick={() =>
                                              handleOpenShortageModal(row.pedido, row.cliente)
                                            }
                                            title={
                                              shortageNote
                                                ? 'Observação de falta registrada — clique para editar'
                                                : 'Clique para informar falta de itens'
                                            }
                                            className="inline-flex items-center gap-1 min-w-0 text-left uppercase underline decoration-dotted underline-offset-2 hover:text-blue-700 dark:hover:text-blue-300 cursor-pointer"
                                          >
                                            <span className="truncate">{displayClienteName}</span>
                                          </button>
                                        )
                                      ) : null}
                                    </div>
                                  )}
                                </td>
                              </>
                            );
                          })()}

                          <td
                            className={`${
                              isAdmin ? 'h-[26px] px-0.5' : 'h-10 px-1'
                            } text-center align-middle border-r border-slate-200/90 dark:border-slate-800`}
                          >
                            {isSeparado ? (
                              <span
                                title={row.separador ? `Separado: ${row.separador}` : 'Pedido separado'}
                                aria-label="Pedido separado"
                                className={`inline-flex items-center justify-center rounded-full bg-emerald-500 text-white shadow-xs ${
                                  isAdmin ? 'w-4 h-4' : 'w-5 h-5'
                                }`}
                              >
                                <Check className={`${isAdmin ? 'w-2.5 h-2.5' : 'w-3 h-3'} stroke-[3]`} />
                              </span>
                            ) : isInSeparation ? (
                              <span
                                title={`Em separação: ${row.separador} (aguardando confirmação do ADM)`}
                                aria-label="Pedido em separação"
                                className={`inline-flex items-center justify-center rounded-full bg-amber-500 text-white shadow-xs ${
                                  isAdmin ? 'w-4 h-4' : 'w-5 h-5'
                                }`}
                              >
                                <Loader2 className={`${isAdmin ? 'w-2.5 h-2.5' : 'w-3 h-3'} motion-safe:animate-spin stroke-[2.75]`} />
                              </span>
                            ) : pendingReq ? (
                              <span
                                title={
                                  isAdmin
                                    ? `Solicitação pendente: ${pendingReq.separador} (aguardando aceitação)`
                                    : `Pedido de separação pendente: ${pendingReq.separador} (aguardando ADM)`
                                }
                                aria-label="Solicitação de separação pendente"
                                className={`inline-flex items-center justify-center rounded-full bg-amber-500 text-white shadow-xs ${
                                  isAdmin ? 'w-4 h-4' : 'w-5 h-5'
                                }`}
                              >
                                <Clock className={`${isAdmin ? 'w-2.5 h-2.5' : 'w-3 h-3'} stroke-[2.5]`} />
                              </span>
                            ) : isDigitando ? (
                              <span
                                title="Pedido em digitação (aguardando ADM liberar)"
                                aria-label="Pedido em digitação"
                                className={`inline-flex items-center justify-center rounded-full bg-orange-500/80 text-white shadow-xs ${
                                  isAdmin ? 'w-4 h-4' : 'w-5 h-5'
                                }`}
                              >
                                <Keyboard className={`${isAdmin ? 'w-2.5 h-2.5' : 'w-3 h-3'} stroke-[2.5]`} />
                              </span>
                            ) : null}
                          </td>

                          <td className={`${isAdmin ? 'h-[26px]' : 'h-10'} p-0 border-r border-slate-200/90 dark:border-slate-800`}>
                            {(() => {
                              const sepColor = getSeparatorColor(row.separador);
                              const sepTextClass = sepColor
                                ? `${sepColor.text} font-bold`
                                : 'text-slate-800 dark:text-slate-200 font-semibold';
                              const queueColor = queueSlot ? getSeparatorColor(queueSlot.separador) : null;
                              const reqColor = pendingReq ? getSeparatorColor(pendingReq.separador) : null;
                              const isResolvingRow =
                                resolvingPedido === row.pedido || resolvingPedido === 'all';
                              const isRequestingRow = requestingPedido === row.pedido;

                              return isAdmin ? (
                                <div className="relative flex items-center h-[26px] w-full group/sep">
                                  {pendingReq && !row.separador.trim() ? (
                                    <div className="flex items-center justify-between gap-1 h-[26px] w-full px-1.5 bg-amber-50/90 dark:bg-amber-950/40">
                                      <button
                                        ref={el => {
                                          publicSepButtonRefs.current[index] = el;
                                        }}
                                        type="button"
                                        data-sep-toggle={index}
                                        onClick={e => {
                                          if (openSepPicker?.index === index) {
                                            setOpenSepPicker(null);
                                          } else {
                                            openSeparatorDropdown(index, e.currentTarget);
                                          }
                                        }}
                                        title={`Solicitação pendente de ${pendingReq.separador} — clique para escolher outro ou use Aceitar/Recusar`}
                                        className="flex items-center gap-1 min-w-0 flex-1 text-left cursor-pointer"
                                      >
                                        <Clock className="w-3 h-3 text-amber-600 dark:text-amber-400 shrink-0" />
                                        <span
                                          className={`text-[10.5px] font-extrabold uppercase truncate leading-none ${
                                            reqColor?.text || 'text-amber-800 dark:text-amber-200'
                                          }`}
                                        >
                                          {pendingReq.separador}
                                        </span>
                                      </button>
                                      <div className="flex items-center gap-0.5 shrink-0">
                                        <button
                                          type="button"
                                          disabled={isResolvingRow}
                                          onClick={() => handleAdminResolveRequest('accept', row.pedido)}
                                          title={`Aceitar ${pendingReq.separador}`}
                                          aria-label={`Aceitar separação pedido ${row.pedido}`}
                                          className="h-5 w-5 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white inline-flex items-center justify-center cursor-pointer transition"
                                        >
                                          {isResolvingRow ? (
                                            <Loader2 className="w-2.5 h-2.5 animate-spin" />
                                          ) : (
                                            <Check className="w-3 h-3 stroke-[3]" />
                                          )}
                                        </button>
                                        <button
                                          type="button"
                                          disabled={isResolvingRow}
                                          onClick={() => handleAdminResolveRequest('reject', row.pedido)}
                                          title={`Recusar solicitação de ${pendingReq.separador}`}
                                          aria-label={`Recusar separação pedido ${row.pedido}`}
                                          className="h-5 w-5 rounded border border-amber-300 dark:border-amber-700 bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/60 text-slate-500 hover:text-rose-600 dark:hover:text-rose-400 disabled:opacity-50 inline-flex items-center justify-center cursor-pointer transition"
                                        >
                                          <X className="w-2.5 h-2.5 stroke-[2.5]" />
                                        </button>
                                      </div>
                                    </div>
                                  ) : isDigitando && !row.separador.trim() ? (
                                    <div className="flex items-center justify-between gap-1 h-[26px] w-full px-1.5 bg-orange-50/85 dark:bg-orange-950/35">
                                      <span className="flex items-center gap-1 min-w-0 text-[10px] font-bold uppercase text-orange-600 dark:text-orange-400 opacity-75 truncate">
                                        <Keyboard className="w-3 h-3 shrink-0" />
                                        <span className="truncate">Em digitação</span>
                                      </span>
                                      <button
                                        type="button"
                                        onClick={() => handleRowDigitandoToggle(index, false)}
                                        title={`Liberar pedido Nº ${row.pedido} para separação`}
                                        aria-label={`Liberar pedido ${row.pedido} para separação`}
                                        className="shrink-0 h-5 px-2 rounded bg-orange-500 hover:bg-orange-600 text-white text-[9.5px] font-extrabold uppercase tracking-tight cursor-pointer transition shadow-xs"
                                      >
                                        Liberar
                                      </button>
                                    </div>
                                  ) : (
                                    <>
                                      {!row.separador.trim() && queueSlot && (
                                        <div
                                          className={`pointer-events-none absolute inset-y-0 left-2 right-6 flex items-center gap-1 min-w-0 overflow-hidden opacity-70 ${
                                            queueColor?.text || 'text-slate-600 dark:text-slate-400'
                                          }`}
                                        >
                                          <span className="text-[9.5px] font-['JetBrains_Mono',monospace] font-black shrink-0">
                                            {queueSlot.position}º
                                          </span>
                                          <span className="text-[11px] font-bold uppercase truncate leading-none">
                                            {queueSlot.separador}
                                          </span>
                                        </div>
                                      )}
                                      <input
                                        ref={el => {
                                          sepInputRefs.current[index] = el;
                                        }}
                                        type="text"
                                        autoComplete="off"
                                        aria-label={`Separador pedido ${row.pedido}`}
                                        value={row.separador}
                                        onClick={e => openSeparatorDropdown(index, e.currentTarget)}
                                        onFocus={e => {
                                          sepFocusValueRef.current[index] = normalizeSeparatorName(
                                            latestDataRef.current.rows[index]?.separador ?? ''
                                          );
                                          openSeparatorDropdown(index, e.currentTarget);
                                        }}
                                        onBlur={() => {
                                          const prevSep = sepFocusValueRef.current[index] ?? '';
                                          delete sepFocusValueRef.current[index];
                                          const curSep = normalizeSeparatorName(
                                            latestDataRef.current.rows[index]?.separador ?? ''
                                          );
                                          if (curSep !== prevSep && prevSep) {
                                            runAutoQueueAssign(latestDataRef.current.rows, {
                                              excludeRowIndices: [index],
                                              immediate: true
                                            });
                                          } else if (pendingOpsRef.current.length > 0) {
                                            void flushPendingOps(false);
                                          }
                                        }}
                                        onChange={e => {
                                          handleRowFieldChange(index, 'separador', e.target.value);
                                          setSepFilterActive(true);
                                          if (!openSepPicker || openSepPicker.index !== index) {
                                            openSeparatorDropdown(index, e.currentTarget);
                                            setSepFilterActive(true);
                                          }
                                        }}
                                        onKeyDown={e => handleCellKeyDown(e, index, 'separador')}
                                        placeholder=""
                                        title={
                                          queueSlot
                                            ? `Pré-separador da fila (${queueSlot.position}º livre): ${queueSlot.separador}`
                                            : undefined
                                        }
                                        className={`relative z-[1] w-full h-[26px] pl-2 pr-6 bg-transparent text-[11px] leading-none uppercase outline-none focus:bg-blue-50/70 dark:focus:bg-blue-950/40 focus:ring-1 focus:ring-inset focus:ring-blue-500/60 transition ${sepTextClass}`}
                                      />
                                      {isDigitando && row.separador.trim() && (
                                        <button
                                          type="button"
                                          tabIndex={-1}
                                          onMouseDown={e => e.preventDefault()}
                                          onClick={e => {
                                            e.stopPropagation();
                                            handleRowDigitandoToggle(index, false);
                                          }}
                                          title={`Liberar pedido Nº ${row.pedido} para separação`}
                                          aria-label={`Liberar pedido ${row.pedido} para separação`}
                                          className="absolute right-5 z-[2] h-4 px-1.5 rounded bg-orange-500 hover:bg-orange-600 text-white text-[8.5px] font-black uppercase tracking-tight cursor-pointer transition"
                                        >
                                          Liberar
                                        </button>
                                      )}
                                      <button
                                        type="button"
                                        tabIndex={-1}
                                        data-sep-toggle={index}
                                        aria-label={`Exibir opções de separador pedido ${row.pedido}`}
                                        title="Exibir separadores salvos"
                                        onMouseDown={e => e.preventDefault()}
                                        onClick={() => {
                                          if (openSepPicker?.index === index) {
                                            setOpenSepPicker(null);
                                          } else {
                                            const el = sepInputRefs.current[index];
                                            if (el) {
                                              el.focus();
                                              openSeparatorDropdown(index, el);
                                            }
                                          }
                                        }}
                                        className={`absolute right-0.5 z-[2] h-5 w-5 rounded inline-flex items-center justify-center text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50/80 dark:hover:bg-blue-950/60 transition cursor-pointer ${
                                          openSepPicker?.index === index
                                            ? 'opacity-100 text-blue-600 dark:text-blue-400'
                                            : 'opacity-45 group-hover/sep:opacity-100 focus:opacity-100'
                                        }`}
                                      >
                                        <ChevronDown
                                          className={`w-3 h-3 transition-transform ${
                                            openSepPicker?.index === index ? 'rotate-180' : ''
                                          }`}
                                        />
                                      </button>
                                    </>
                                  )}
                                </div>
                              ) : isDigitando && !row.separador.trim() ? (
                                <div
                                  title="Pedido em digitação — bloqueado para separação até o ADM liberar"
                                  className="h-10 px-2.5 flex items-center gap-1.5 text-[11px] font-bold uppercase text-orange-600 dark:text-orange-400 opacity-75 select-none"
                                >
                                  <Keyboard className="w-3.5 h-3.5 shrink-0" />
                                  <span className="truncate">Em digitação</span>
                                </div>
                              ) : canPublicRequest ? (
                                <button
                                  ref={el => {
                                    publicSepButtonRefs.current[index] = el;
                                  }}
                                  type="button"
                                  data-sep-toggle={index}
                                  disabled={isRequestingRow}
                                  onClick={e => {
                                    if (openSepPicker?.index === index) {
                                      setOpenSepPicker(null);
                                    } else {
                                      openSeparatorDropdown(index, e.currentTarget);
                                    }
                                  }}
                                  title={
                                    pendingReq
                                      ? `Solicitação pendente: ${pendingReq.separador} (aguardando ADM). Clique para alterar ou cancelar.`
                                      : 'Clique para solicitar a marcação deste pedido como separado com seu nome'
                                  }
                                  aria-label={
                                    pendingReq
                                      ? `Solicitação pendente para pedido ${row.pedido}: ${pendingReq.separador}`
                                      : `Solicitar separação para pedido ${row.pedido}`
                                  }
                                  className={`h-10 w-full px-2.5 flex items-center justify-between gap-1.5 text-left transition cursor-pointer disabled:opacity-70 ${
                                    pendingReq
                                      ? 'bg-amber-50/90 dark:bg-amber-950/35 hover:bg-amber-100/80 dark:hover:bg-amber-950/55'
                                      : openSepPicker?.index === index
                                      ? 'bg-blue-50/80 dark:bg-blue-950/40 ring-1 ring-inset ring-blue-500/60'
                                      : 'hover:bg-blue-50/60 dark:hover:bg-blue-950/30'
                                  }`}
                                >
                                  {pendingReq ? (
                                    <span className="flex items-center gap-1.5 min-w-0 flex-1">
                                      <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
                                      <span
                                        className={`text-xs font-extrabold uppercase truncate ${
                                          reqColor?.text || 'text-amber-800 dark:text-amber-200'
                                        }`}
                                      >
                                        {pendingReq.separador}
                                      </span>
                                      <span className="hidden sm:inline text-[9px] font-bold uppercase tracking-wide text-amber-700 dark:text-amber-300 shrink-0">
                                        · pend.
                                      </span>
                                    </span>
                                  ) : queueSlot ? (
                                    <span
                                      className={`inline-flex items-center gap-1.5 min-w-0 opacity-70 ${
                                        queueColor?.text || 'text-slate-600 dark:text-slate-400'
                                      }`}
                                    >
                                      <span className="font-['JetBrains_Mono',monospace] text-[10px] font-black shrink-0">
                                        {queueSlot.position}º
                                      </span>
                                      <span className="text-xs font-extrabold uppercase truncate">
                                        {queueSlot.separador}
                                      </span>
                                    </span>
                                  ) : (
                                    <span className="text-[11px] font-medium text-slate-400 dark:text-slate-500 truncate">
                                      {isRequestingRow ? 'Enviando...' : 'Solicitar...'}
                                    </span>
                                  )}
                                  {isRequestingRow ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin text-blue-600 dark:text-blue-400 shrink-0" />
                                  ) : (
                                    <ChevronDown
                                      className={`w-3.5 h-3.5 shrink-0 transition-transform ${
                                        pendingReq
                                          ? 'text-amber-600 dark:text-amber-400'
                                          : 'text-slate-400'
                                      } ${openSepPicker?.index === index ? 'rotate-180' : ''}`}
                                    />
                                  )}
                                </button>
                              ) : row.separador.trim() ? (
                                <div className={`h-10 px-2.5 flex items-center text-[11px] sm:text-xs uppercase truncate ${sepTextClass}`}>
                                  {row.separador}
                                </div>
                              ) : queueSlot ? (
                                <div
                                  title={`Pré-separador da fila (${queueSlot.position}º livre): ${queueSlot.separador}`}
                                  className={`h-10 px-2.5 flex items-center gap-1.5 min-w-0 opacity-70 ${
                                    queueColor?.text || 'text-slate-600 dark:text-slate-400'
                                  }`}
                                >
                                  <span className="font-['JetBrains_Mono',monospace] text-[10px] font-black shrink-0">
                                    {queueSlot.position}º
                                  </span>
                                  <span className="text-[11px] sm:text-xs font-bold uppercase truncate">
                                    {queueSlot.separador}
                                  </span>
                                </div>
                              ) : (
                                <div className={`h-10 px-2.5 flex items-center text-[11px] sm:text-xs uppercase truncate ${sepTextClass}`} />
                              );
                            })()}
                          </td>

                          <td className={`${isAdmin ? 'h-[26px]' : 'h-10'} p-0`}>
                            <div className={`flex items-center ${isAdmin ? 'h-[26px]' : 'h-10'} w-full`}>
                              <div className="flex-1 min-w-0 h-full">
                                {isAdmin ? (
                                  <input
                                    ref={el => {
                                      obsInputRefs.current[index] = el;
                                    }}
                                    type="text"
                                    aria-label={`Observação pedido ${row.pedido}`}
                                    value={row.obs || ''}
                                    onChange={e => handleRowFieldChange(index, 'obs', e.target.value)}
                                    onBlur={() => {
                                      if (pendingOpsRef.current.length > 0) void flushPendingOps(false);
                                    }}
                                    onKeyDown={e => handleCellKeyDown(e, index, 'obs')}
                                    maxLength={120}
                                    placeholder=""
                                    className="w-full h-[26px] px-2 bg-transparent text-[11px] leading-none font-medium uppercase text-slate-700 dark:text-slate-300 outline-none focus:bg-blue-50/70 dark:focus:bg-blue-950/40 focus:ring-1 focus:ring-inset focus:ring-blue-500/60 transition"
                                  />
                                ) : (
                                  <div className="h-10 px-3 flex items-center text-xs sm:text-[13px] font-medium uppercase text-slate-600 dark:text-slate-300 truncate">
                                    {row.obs || ''}
                                  </div>
                                )}
                              </div>
                              <label
                                title={
                                  isSeparado
                                    ? 'Pedido confirmado como separado (ícone verde)'
                                    : row.cliente.trim() || row.separador.trim()
                                    ? 'Marcar pedido como separado (exibe ícone verde)'
                                    : 'Adicione um cliente ou separador primeiro'
                                }
                                className={`${
                                  isAdmin ? 'h-[26px] w-7' : 'h-10 w-10'
                                } shrink-0 border-l border-slate-200/90 dark:border-slate-800 inline-flex items-center justify-center ${
                                  isAdmin && (row.cliente.trim() || row.separador.trim())
                                    ? 'cursor-pointer hover:bg-emerald-50/80 dark:hover:bg-emerald-950/40'
                                    : ''
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={isSeparado}
                                  disabled={!isAdmin || (!row.cliente.trim() && !row.separador.trim())}
                                  onChange={e => handleRowSeparadoToggle(index, e.target.checked)}
                                  aria-label={`Marcar pedido ${row.pedido} como separado`}
                                  className={`${
                                    isAdmin ? 'w-3 h-3' : 'w-4 h-4'
                                  } accent-emerald-600 cursor-pointer disabled:cursor-default disabled:opacity-45`}
                                />
                              </label>
                              <label
                                title={
                                  isPriority
                                    ? 'Pedido marcado como prioridade'
                                    : 'Marcar cliente como prioridade (vermelho)'
                                }
                                className={`${
                                  isAdmin ? 'h-[26px] w-7' : 'h-10 w-10'
                                } shrink-0 border-l border-slate-200/90 dark:border-slate-800 inline-flex items-center justify-center ${
                                  isAdmin ? 'cursor-pointer hover:bg-red-50/70 dark:hover:bg-red-950/40' : ''
                                }`}
                              >
                                <input
                                  type="checkbox"
                                  checked={isPriority}
                                  disabled={!isAdmin}
                                  onChange={e => handleRowPriorityToggle(index, e.target.checked)}
                                  aria-label={`Marcar pedido ${row.pedido} como prioridade`}
                                  className={`${
                                    isAdmin ? 'w-3 h-3' : 'w-4 h-4'
                                  } accent-red-600 cursor-pointer disabled:cursor-default`}
                                />
                              </label>
                            </div>
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
                </div>
              </>
            )}
          </section>
        )}

        {/* SUBTAB 2: HISTÓRICO PÓS-00H (ADM ONLY) */}
        {isAdmin && activeSubTab === 'historico' && (
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 space-y-4">
            <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div>
                <h2 className="text-base font-extrabold text-slate-900 dark:text-white font-['Plus_Jakarta_Sans',sans-serif]">
                  Histórico de Pedidos Arquivados
                </h2>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Listas salvas automaticamente após 00h na virada do dia ou arquivadas manualmente.
                </p>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                {!showMonthlyAnalytics && (
                  <div className="relative">
                    <Search className="w-3.5 h-3.5 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      type="text"
                      value={historySearch}
                      onChange={e => setHistorySearch(e.target.value)}
                      placeholder="Buscar data ou cliente..."
                      className="h-9 pl-8 pr-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500"
                    />
                  </div>
                )}
                <button
                  type="button"
                  onClick={() => setShowMonthlyAnalytics(prev => !prev)}
                  aria-pressed={showMonthlyAnalytics}
                  title="Analisar dados de todas as planilhas arquivadas por mês"
                  className={`h-9 px-3 rounded-xl border text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer ${
                    showMonthlyAnalytics
                      ? 'border-blue-600 bg-blue-600 text-white hover:bg-blue-700'
                      : 'border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 hover:bg-blue-100 dark:hover:bg-blue-900/50 text-blue-700 dark:text-blue-300'
                  }`}
                >
                  <BarChart3 className="w-3.5 h-3.5" />
                  <span>Análise por Mês</span>
                </button>
                <button
                  type="button"
                  onClick={() => loadHistory(true)}
                  className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1.5 cursor-pointer"
                >
                  <RotateCcw className={`w-3.5 h-3.5 ${historyLoading ? 'animate-spin' : ''}`} />
                  <span>Recarregar</span>
                </button>
              </div>
            </div>

            {historyLoading ? (
              <div className="space-y-2.5">
                {Array.from({ length: 4 }).map((_, i) => (
                  <div key={i} className="h-16 rounded-xl bg-slate-100 dark:bg-slate-800/70 animate-pulse" />
                ))}
              </div>
            ) : showMonthlyAnalytics ? (
              <ArchivedHistoryMonthlyAnalytics
                historyList={historyList}
                getSeparatorColor={getSeparatorColor}
                onClose={() => setShowMonthlyAnalytics(false)}
                onOpenSheet={historyId => {
                  setShowMonthlyAnalytics(false);
                  setHistorySearch('');
                  setExpandedHistoryId(historyId);
                  setHistoryStatsId(null);
                }}
                onFilterMonthInList={monthSearchToken => {
                  setShowMonthlyAnalytics(false);
                  setHistorySearch(monthSearchToken);
                }}
                onToast={onToast}
              />
            ) : filteredHistory.length === 0 ? (
              <div className="py-12 text-center border border-dashed border-slate-200 dark:border-slate-800 rounded-xl space-y-1.5">
                <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
                  Nenhum histórico registrado ainda
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Após 00h de cada dia com pedidos lançados, a lista será arquivada aqui automaticamente.
                </p>
              </div>
            ) : (
              <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                {filteredHistory.map(item => {
                  const isExpanded = expandedHistoryId === item.id;
                  const isEditingThis = editingHistoryId === item.id && historyEditDraft !== null;
                  const isShowingStats = isExpanded && historyStatsId === item.id && !isEditingThis;
                  const isItemOpen = (isEditingThis ? historyEditDraft.status : item.status) === 'aberto';
                  const itemPendingRequests = archivedPendingByHistoryId.get(item.id) || [];
                  const isStatusBusy = updatingHistoryStatusId === item.id;
                  const historySourceRows = isEditingThis ? historyEditDraft.rows : item.rows;
                  const itemStats = isShowingStats ? computeOrderRowsStats(historySourceRows) : null;
                  const historyDuplicateSeqs = computeDuplicateClientSequences(historySourceRows);
                  const displayRowsWithIdx = isEditingThis
                    ? historyEditDraft.rows
                        .map((row, idx) => ({ row, idx }))
                        .filter(({ row, idx }) => {
                          if (historyEditShowAll) return true;
                          if (historyExtraVisibleRows.includes(idx)) return true;
                          return (
                            row.cliente.trim() !== '' ||
                            row.separador.trim() !== '' ||
                            String(row.obs ?? '').trim() !== ''
                          );
                        })
                    : item.rows
                        .map((row, idx) => ({ row, idx }))
                        .filter(
                          ({ row }) =>
                            row.cliente.trim() !== '' ||
                            row.separador.trim() !== '' ||
                            String(row.obs ?? '').trim() !== ''
                        );
                  const draftFilledCount = isEditingThis
                    ? countFilledDailyOrderRows(historyEditDraft.rows)
                    : item.filledCount;
                  const printTarget = isEditingThis
                    ? {
                        ...item,
                        dateKey: historyEditDraft.dateKey,
                        dateLabel: historyEditDraft.dateLabel,
                        notaAnterior: historyEditDraft.notaAnterior,
                        rows: historyEditDraft.rows,
                        filledCount: draftFilledCount
                      }
                    : item;

                  return (
                    <div
                      key={item.id}
                      className={`bg-white dark:bg-slate-900 ${
                        isItemOpen ? 'border-l-4 border-l-amber-500' : ''
                      }`}
                    >
                      <div className="px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5 hover:bg-slate-50/70 dark:hover:bg-slate-800/40 transition">
                        <div className="min-w-0">
                          <div className="flex items-center gap-2 flex-wrap">
                            <span className="text-sm font-bold text-slate-900 dark:text-white font-['JetBrains_Mono',monospace] tabular-nums">
                              {isEditingThis ? historyEditDraft.dateLabel : item.dateLabel}
                            </span>
                            {(isEditingThis ? historyEditDraft.notaAnterior : item.notaAnterior) && (
                              <span className="text-xs font-semibold uppercase text-slate-600 dark:text-slate-300">
                                · {isEditingThis ? historyEditDraft.notaAnterior : item.notaAnterior}
                              </span>
                            )}
                            {itemPendingRequests.length > 0 && (
                              <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-300 dark:border-amber-700 inline-flex items-center gap-1 tabular-nums">
                                <Clock className="w-2.5 h-2.5" />
                                {itemPendingRequests.length} pend.
                              </span>
                            )}
                            {isEditingThis && (
                              <span className="text-[10px] font-bold uppercase tracking-wider px-1.5 py-0.5 rounded bg-amber-100 dark:bg-amber-950/60 text-amber-800 dark:text-amber-300 border border-amber-200 dark:border-amber-800">
                                Editando
                              </span>
                            )}
                          </div>
                          <div className="text-xs text-slate-500 dark:text-slate-400 mt-0.5 font-['JetBrains_Mono',monospace] tabular-nums">
                            {draftFilledCount} pedido(s) registrado(s)
                            {item.updatedBy ? ` · ${item.updatedBy}` : ''}
                          </div>
                        </div>

                        <div className="flex items-center gap-2 flex-wrap shrink-0">
                          {!isEditingThis && (
                            <button
                              type="button"
                              disabled={isStatusBusy}
                              onClick={() => requestToggleHistoryStatus(item)}
                              title={
                                isItemOpen
                                  ? 'Clique para marcar como Concluída e liberar a planilha de hoje para o público'
                                  : 'Clique para deixar Em aberto e disponível para os separadores continuarem'
                              }
                              className={`h-8 px-2.5 rounded-lg border text-xs font-bold inline-flex items-center gap-1 transition cursor-pointer disabled:opacity-60 ${
                                isItemOpen
                                  ? 'border-amber-300 dark:border-amber-700 bg-amber-100 dark:bg-amber-950/60 hover:bg-amber-200/80 dark:hover:bg-amber-900/60 text-amber-900 dark:text-amber-200'
                                  : 'border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-emerald-800 dark:text-emerald-300'
                              }`}
                            >
                              {isStatusBusy ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : isItemOpen ? (
                                <Clock className="w-3.5 h-3.5" />
                              ) : (
                                <CheckCircle2 className="w-3.5 h-3.5" />
                              )}
                              <span>{isItemOpen ? 'Em aberto' : 'Concluída'}</span>
                            </button>
                          )}

                          {!isEditingThis && (
                            <button
                              type="button"
                              onClick={() => {
                                if (isExpanded && historyStatsId === item.id) {
                                  setHistoryStatsId(null);
                                } else {
                                  setExpandedHistoryId(item.id);
                                  setHistoryStatsId(item.id);
                                }
                              }}
                              aria-pressed={isShowingStats}
                              title={`Visualizar dados e estatísticas de ${item.dateLabel}`}
                              aria-label={`Visualizar dados da planilha de ${item.dateLabel}`}
                              className={`h-8 px-2.5 rounded-lg border text-xs font-bold inline-flex items-center gap-1 transition cursor-pointer ${
                                isShowingStats
                                  ? 'border-blue-500 bg-blue-600 text-white hover:bg-blue-700'
                                  : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200'
                              }`}
                            >
                              <BarChart3 className="w-3.5 h-3.5" />
                              <span>Dados</span>
                            </button>
                          )}

                          {isEditingThis ? (
                            <button
                              type="button"
                              disabled={historyEditSaving}
                              onClick={handleCancelEditHistory}
                              className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer disabled:opacity-50"
                            >
                              <X className="w-3.5 h-3.5" />
                              <span>Cancelar</span>
                            </button>
                          ) : (
                            <button
                              type="button"
                              onClick={() => handleStartEditHistory(item)}
                              title="Editar lista arquivada"
                              className="h-8 px-2.5 rounded-lg border border-amber-200 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/40 hover:bg-amber-100 dark:hover:bg-amber-900/50 text-xs font-bold text-amber-800 dark:text-amber-300 inline-flex items-center gap-1 transition cursor-pointer"
                            >
                              <Pencil className="w-3.5 h-3.5" />
                              <span>Editar</span>
                            </button>
                          )}

                          {!isEditingThis && isAdmin && onCreateRouteFromHistory && (
                            <button
                              type="button"
                              disabled={isItemOpen || draftFilledCount === 0}
                              onClick={() => onCreateRouteFromHistory(item)}
                              title={
                                isItemOpen
                                  ? 'Disponível apenas para planilhas concluídas.'
                                  : draftFilledCount === 0
                                  ? 'Esta planilha não possui pedidos registrados.'
                                  : `Criar rota com os clientes da planilha concluída de ${item.dateLabel}`
                              }
                              aria-label={`Criar rota da planilha de ${item.dateLabel}`}
                              className={`h-8 w-8 inline-flex items-center justify-center rounded-lg border transition ${
                                isItemOpen || draftFilledCount === 0
                                  ? 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/40 text-slate-300 dark:text-slate-600 cursor-not-allowed'
                                  : 'border-emerald-200 dark:border-emerald-800 bg-emerald-50/70 dark:bg-emerald-950/35 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-emerald-700 dark:text-emerald-300 cursor-pointer'
                              }`}
                            >
                              <RouteIcon className="w-3.5 h-3.5" />
                            </button>
                          )}

                          <button
                            type="button"
                            onClick={() => printSheet(printTarget)}
                            title="Imprimir planilha"
                            aria-label={`Imprimir planilha de ${isEditingThis ? historyEditDraft.dateLabel : item.dateLabel}`}
                            className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-600 dark:text-slate-300 transition cursor-pointer"
                          >
                            <Printer className="w-3.5 h-3.5" />
                          </button>

                          {!isEditingThis && (
                            confirmDeleteHistoryId === item.id ? (
                              <div className="flex items-center gap-1">
                                <button
                                  type="button"
                                  onClick={() => handleDeleteHistory(item.id)}
                                  className="h-8 px-2.5 rounded-lg bg-rose-600 hover:bg-rose-700 text-white text-xs font-bold cursor-pointer"
                                >
                                  Excluir
                                </button>
                                <button
                                  type="button"
                                  onClick={() => setConfirmDeleteHistoryId(null)}
                                  className="h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-slate-600 dark:text-slate-300 cursor-pointer"
                                >
                                  Não
                                </button>
                              </div>
                            ) : (
                              <button
                                type="button"
                                onClick={() => setConfirmDeleteHistoryId(item.id)}
                                title="Excluir registro do histórico"
                                className="h-8 w-8 inline-flex items-center justify-center rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-rose-600 hover:border-rose-200 dark:hover:border-rose-800 transition cursor-pointer"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )
                          )}

                          <button
                            type="button"
                            onClick={() => {
                              if (isExpanded) {
                                if (isEditingThis) handleCancelEditHistory();
                                if (historyStatsId === item.id) setHistoryStatsId(null);
                                setExpandedHistoryId(null);
                              } else {
                                setHistoryStatsId(null);
                                setExpandedHistoryId(item.id);
                              }
                            }}
                            className="h-8 px-3 rounded-lg bg-blue-50 dark:bg-blue-950/50 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 text-xs font-bold inline-flex items-center gap-1 cursor-pointer"
                          >
                            <span>{isExpanded ? 'Ocultar' : 'Ver Lista'}</span>
                            {isExpanded ? (
                              <ChevronUp className="w-3.5 h-3.5" />
                            ) : (
                              <ChevronDown className="w-3.5 h-3.5" />
                            )}
                          </button>
                        </div>
                      </div>

                      {isExpanded && (
                        <div className="px-4 pb-4 pt-2 bg-slate-50/70 dark:bg-slate-950/40 space-y-2.5">
                          {isShowingStats && itemStats && (
                            <div className="p-3 sm:p-4 rounded-xl border border-blue-200/80 dark:border-blue-900/70 bg-white dark:bg-slate-900 space-y-4">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-2">
                                  <BarChart3 className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                                  <h3 className="text-xs font-extrabold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                                    Dados da planilha · {item.dateLabel}
                                  </h3>
                                </div>
                                <button
                                  type="button"
                                  onClick={() => setHistoryStatsId(null)}
                                  className="h-7 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:bg-slate-100 dark:hover:bg-slate-700 text-[11px] font-bold text-slate-700 dark:text-slate-200 cursor-pointer"
                                >
                                  Ver lista
                                </button>
                              </div>

                              <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
                                <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 space-y-0.5 min-w-0">
                                  <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                                    Total de pedidos
                                  </span>
                                  <div className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white font-['JetBrains_Mono',monospace] tabular-nums">
                                    {itemStats.totalTracked}
                                  </div>
                                  <div className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                                    {itemStats.priorityTotal > 0
                                      ? `${itemStats.priorityTotal} com prioridade`
                                      : `${draftFilledCount} linha(s) preenchida(s)`}
                                  </div>
                                </div>

                                <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-900/70 bg-emerald-50/50 dark:bg-emerald-950/25 p-3 space-y-0.5 min-w-0">
                                  <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 block">
                                    Separados
                                  </span>
                                  <div className="flex flex-wrap items-baseline gap-x-1.5">
                                    <span className="text-xl sm:text-2xl font-extrabold text-emerald-700 dark:text-emerald-400 font-['JetBrains_Mono',monospace] tabular-nums">
                                      {itemStats.separatedPct}
                                    </span>
                                    <span className="text-xs font-bold text-emerald-600/80 dark:text-emerald-300/80 font-['JetBrains_Mono',monospace] tabular-nums">
                                      ({itemStats.separatedCount})
                                    </span>
                                  </div>
                                  <div className="text-[10px] text-emerald-700/80 dark:text-emerald-300/80">
                                    com separador
                                  </div>
                                </div>

                                <div className="rounded-xl border border-amber-200/80 dark:border-amber-900/70 bg-amber-50/50 dark:bg-amber-950/25 p-3 space-y-0.5 min-w-0">
                                  <span className="text-[10px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400 block">
                                    Sem separador
                                  </span>
                                  <div className="flex flex-wrap items-baseline gap-x-1.5">
                                    <span className="text-xl sm:text-2xl font-extrabold text-amber-700 dark:text-amber-400 font-['JetBrains_Mono',monospace] tabular-nums">
                                      {itemStats.withoutSepPct}
                                    </span>
                                    <span className="text-xs font-bold text-amber-600/80 dark:text-amber-300/80 font-['JetBrains_Mono',monospace] tabular-nums">
                                      ({itemStats.withoutSepCount})
                                    </span>
                                  </div>
                                  <div className="text-[10px] text-amber-700/80 dark:text-amber-300/80">
                                    aguardando separador
                                  </div>
                                </div>

                                <div className="rounded-xl border border-blue-200/80 dark:border-blue-900/70 bg-blue-50/50 dark:bg-blue-950/25 p-3 space-y-0.5 min-w-0">
                                  <span className="text-[10px] font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400 block">
                                    Separadores ativos
                                  </span>
                                  <div className="text-xl sm:text-2xl font-extrabold text-blue-700 dark:text-blue-400 font-['JetBrains_Mono',monospace] tabular-nums">
                                    {itemStats.bySeparator.length}
                                  </div>
                                  <div className="text-[10px] text-blue-700/80 dark:text-blue-300/80">
                                    {itemStats.bySeparator.length === 1
                                      ? 'separador com pedidos'
                                      : 'separadores com pedidos'}
                                  </div>
                                </div>
                              </div>

                              <div className="space-y-2">
                                <div className="flex items-center justify-between text-[11px] text-slate-500 dark:text-slate-400 font-['JetBrains_Mono',monospace] tabular-nums">
                                  <span className="font-sans font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                                    Distribuição
                                  </span>
                                  <span>
                                    {itemStats.separatedCount} de {itemStats.totalTracked} pedido(s)
                                  </span>
                                </div>
                                <div className="h-3 w-full rounded-full overflow-hidden bg-slate-200 dark:bg-slate-800 flex">
                                  {itemStats.totalTracked > 0 && (
                                    <>
                                      <div
                                        className="h-full bg-emerald-500 transition-all duration-300"
                                        style={{ width: `${itemStats.separatedPctNum}%` }}
                                      />
                                      <div
                                        className="h-full bg-amber-400 transition-all duration-300"
                                        style={{ width: `${itemStats.withoutSepPctNum}%` }}
                                      />
                                    </>
                                  )}
                                </div>
                              </div>

                              {itemStats.bySeparator.length === 0 ? (
                                <p className="text-xs text-slate-500 dark:text-slate-400 text-center py-4 border border-dashed border-slate-200 dark:border-slate-800 rounded-xl">
                                  Nenhum pedido separado nesta planilha ainda.
                                </p>
                              ) : (
                                <div className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                                  {itemStats.bySeparator.map(sepItem => {
                                    const sepColor = getSeparatorColor(sepItem.name);
                                    return (
                                      <div key={sepItem.name} className="px-3 py-2.5 bg-white dark:bg-slate-900 space-y-1.5">
                                        <div className="flex flex-wrap items-center justify-between gap-2">
                                          <div className="flex items-center gap-2 min-w-0">
                                            <span
                                              className={`w-2.5 h-2.5 rounded-full shrink-0 ${sepColor?.dot || 'bg-blue-600'}`}
                                              aria-hidden="true"
                                            />
                                            <span
                                              className={`text-xs font-bold uppercase truncate ${
                                                sepColor?.text || 'text-slate-900 dark:text-slate-100'
                                              }`}
                                            >
                                              {sepItem.name}
                                            </span>
                                            {sepItem.priorityCount > 0 && (
                                              <span className="text-[10px] font-bold text-red-600 dark:text-red-400 tabular-nums shrink-0">
                                                · {sepItem.priorityCount} prio.
                                              </span>
                                            )}
                                          </div>
                                          <span className="text-[11px] font-['JetBrains_Mono',monospace] tabular-nums text-slate-600 dark:text-slate-300">
                                            <strong className="text-slate-900 dark:text-white">{sepItem.count}</strong>{' '}
                                            {sepItem.count === 1 ? 'pedido' : 'pedidos'} (
                                            {formatPct(sepItem.count, itemStats.separatedCount)} sep. ·{' '}
                                            {formatPct(sepItem.count, itemStats.totalTracked)} total)
                                          </span>
                                        </div>
                                        <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                                          <div
                                            className={`h-full rounded-full ${sepColor?.dot || 'bg-blue-600'}`}
                                            style={{ width: `${Math.max(sepItem.pctOfSeparated, 2)}%` }}
                                          />
                                        </div>
                                      </div>
                                    );
                                  })}
                                </div>
                              )}
                            </div>
                          )}

                          {itemPendingRequests.length > 0 && (
                            <div className="p-3 rounded-xl border border-amber-200 dark:border-amber-800/80 bg-amber-50/90 dark:bg-amber-950/35 space-y-2">
                              <div className="flex flex-wrap items-center justify-between gap-2">
                                <div className="flex items-center gap-1.5 text-xs font-extrabold text-amber-900 dark:text-amber-200">
                                  <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400" />
                                  <span>
                                    {itemPendingRequests.length === 1
                                      ? '1 solicitação pendente nesta planilha arquivada'
                                      : `${itemPendingRequests.length} solicitações pendentes nesta planilha arquivada`}
                                  </span>
                                </div>
                                {itemPendingRequests.length >= 2 && (
                                  <button
                                    type="button"
                                    disabled={resolvingArchivedKey !== null}
                                    onClick={() =>
                                      void handleAdminResolveArchivedRequest(item, 'accept', undefined, true)
                                    }
                                    className="h-7 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    {resolvingArchivedKey === `${item.id}:all` ? (
                                      <Loader2 className="w-3 h-3 animate-spin" />
                                    ) : (
                                      <Check className="w-3 h-3 stroke-[2.5]" />
                                    )}
                                    <span>Aceitar todas</span>
                                  </button>
                                )}
                              </div>
                              <div className="flex flex-wrap gap-2">
                                {itemPendingRequests.map(reqItem => {
                                  const isBusy =
                                    resolvingArchivedKey === `${item.id}:${reqItem.pedido}` ||
                                    resolvingArchivedKey === `${item.id}:all`;
                                  const sepColor = getSeparatorColor(reqItem.separador);
                                  return (
                                    <div
                                      key={`${item.id}-${reqItem.pedido}`}
                                      className="inline-flex items-center gap-2 pl-2.5 pr-1.5 py-1 rounded-xl bg-white dark:bg-slate-900 border border-amber-200/90 dark:border-amber-800 text-[11px]"
                                    >
                                      <span className="font-['JetBrains_Mono',monospace] font-extrabold text-slate-900 dark:text-white">
                                        #{reqItem.pedido}
                                      </span>
                                      <span className="font-bold uppercase text-slate-700 dark:text-slate-200 truncate max-w-[140px]">
                                        {item.rows[reqItem.pedido - 1]?.cliente?.trim() || reqItem.cliente}
                                      </span>
                                      <span className="text-slate-400">→</span>
                                      <span
                                        className={`font-extrabold uppercase ${
                                          sepColor?.text || 'text-amber-700 dark:text-amber-300'
                                        }`}
                                      >
                                        {reqItem.separador}
                                      </span>
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() =>
                                          void handleAdminResolveArchivedRequest(
                                            item,
                                            'accept',
                                            reqItem.pedido
                                          )
                                        }
                                        className="h-6 px-2 rounded-md bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-[10px] font-bold inline-flex items-center gap-0.5 cursor-pointer"
                                      >
                                        <Check className="w-3 h-3 stroke-[3]" />
                                        <span>Aceitar</span>
                                      </button>
                                      <button
                                        type="button"
                                        disabled={isBusy}
                                        onClick={() =>
                                          void handleAdminResolveArchivedRequest(
                                            item,
                                            'reject',
                                            reqItem.pedido
                                          )
                                        }
                                        aria-label={`Recusar solicitação pedido ${reqItem.pedido}`}
                                        className="h-6 w-6 rounded-md border border-slate-200 dark:border-slate-700 text-slate-500 hover:text-rose-600 inline-flex items-center justify-center cursor-pointer"
                                      >
                                        <X className="w-3 h-3 stroke-[2.5]" />
                                      </button>
                                    </div>
                                  );
                                })}
                              </div>
                            </div>
                          )}

                          {isEditingThis && (
                            <div className="space-y-2.5 p-3 rounded-xl border border-amber-200 dark:border-amber-800/80 bg-amber-50/60 dark:bg-amber-950/25">
                              <div className="grid grid-cols-1 md:grid-cols-[160px_150px_1fr] gap-2.5">
                                <div className="flex flex-col gap-1">
                                  <label
                                    htmlFor={`history-date-${item.id}`}
                                    className="text-[10px] font-bold uppercase tracking-wider text-amber-900 dark:text-amber-300"
                                  >
                                    Data
                                  </label>
                                  <input
                                    id={`history-date-${item.id}`}
                                    type="date"
                                    value={historyEditDraft.dateKey}
                                    onChange={e => {
                                      const val = e.target.value;
                                      if (!val) return;
                                      setHistoryEditDraft(prev =>
                                        prev
                                          ? {
                                              ...prev,
                                              dateKey: val,
                                              dateLabel: formatPtBrDateFromKey(val)
                                            }
                                          : prev
                                      );
                                    }}
                                    className="w-full h-8 px-2.5 rounded-lg border border-amber-300/80 dark:border-amber-700 bg-white dark:bg-slate-900 text-xs font-bold font-['JetBrains_Mono',monospace] text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500"
                                  />
                                </div>

                                <div className="flex flex-col gap-1">
                                  <label
                                    htmlFor={`history-status-${item.id}`}
                                    className="text-[10px] font-bold uppercase tracking-wider text-amber-900 dark:text-amber-300"
                                  >
                                    Status
                                  </label>
                                  <select
                                    id={`history-status-${item.id}`}
                                    value={historyEditDraft.status}
                                    onChange={e => {
                                      const val: OrderSheetStatus =
                                        e.target.value === 'aberto' ? 'aberto' : 'concluido';
                                      setHistoryEditDraft(prev =>
                                        prev ? { ...prev, status: val } : prev
                                      );
                                    }}
                                    className="w-full h-8 px-2.5 rounded-lg border border-amber-300/80 dark:border-amber-700 bg-white dark:bg-slate-900 text-xs font-bold text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500"
                                  >
                                    <option value="concluido">Concluída</option>
                                    <option value="aberto">Em aberto</option>
                                  </select>
                                </div>

                                <div className="flex flex-col gap-1 min-w-0">
                                  <label
                                    htmlFor={`history-nota-${item.id}`}
                                    className="text-[10px] font-bold uppercase tracking-wider text-amber-900 dark:text-amber-300"
                                  >
                                    Texto manual / Nota
                                  </label>
                                  <input
                                    id={`history-nota-${item.id}`}
                                    type="text"
                                    value={historyEditDraft.notaAnterior}
                                    onChange={e =>
                                      setHistoryEditDraft(prev =>
                                        prev
                                          ? {
                                              ...prev,
                                              notaAnterior: e.target.value.toUpperCase().slice(0, 120)
                                            }
                                          : prev
                                      )
                                    }
                                    placeholder="EX: + 6 DE ONTEM..."
                                    className="w-full h-8 px-2.5 rounded-lg border border-amber-300/80 dark:border-amber-700 bg-white dark:bg-slate-900 text-xs font-bold uppercase text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500 focus:ring-1 focus:ring-blue-500/40"
                                  />
                                </div>
                              </div>

                              <div className="flex items-center justify-end gap-2 flex-wrap pt-1">
                                {!historyEditShowAll && (
                                  <button
                                    type="button"
                                    onClick={handleAddHistoryDraftRow}
                                    className="h-8 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer"
                                  >
                                    <Plus className="w-3.5 h-3.5" />
                                    <span>Adicionar linha</span>
                                  </button>
                                )}

                                <button
                                  type="button"
                                  onClick={() => setHistoryEditShowAll(v => !v)}
                                  className="h-8 px-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer"
                                >
                                  {historyEditShowAll ? 'Só preenchidas' : 'Mostrar todas (60)'}
                                </button>

                                <button
                                  type="button"
                                  disabled={historyEditSaving}
                                  onClick={handleCancelEditHistory}
                                  className="h-8 px-3 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer disabled:opacity-50"
                                >
                                  Cancelar
                                </button>

                                <button
                                  type="button"
                                  disabled={historyEditSaving}
                                  onClick={() => handleSaveHistoryEdit(item)}
                                  className="h-8 px-3.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-xs transition cursor-pointer disabled:opacity-60"
                                >
                                  {historyEditSaving ? (
                                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                  ) : (
                                    <Save className="w-3.5 h-3.5" />
                                  )}
                                  <span>{historyEditSaving ? 'Salvando...' : 'Salvar alterações'}</span>
                                </button>
                              </div>
                            </div>
                          )}

                          <div className="border border-slate-200 dark:border-slate-800 rounded-xl overflow-x-auto overflow-y-hidden no-scrollbar overscroll-y-auto bg-white dark:bg-slate-900">
                            <table className="w-full min-w-[690px] table-fixed border-collapse text-left">
                              <colgroup>
                                <col className="w-[56px]" />
                                <col className="w-[100px]" />
                                <col />
                                <col className="w-[38px]" />
                                <col className="w-[21%]" />
                                <col className="w-[25%]" />
                              </colgroup>
                              <thead>
                                <tr className="bg-slate-100 dark:bg-slate-800 border-b border-slate-200 dark:border-slate-700 text-[10px] font-bold uppercase text-slate-600 dark:text-slate-300">
                                  <th className="py-2 px-2 text-center border-r border-slate-200 dark:border-slate-700">
                                    PEDIDO
                                  </th>
                                  <th className="py-2 px-2 text-center border-r border-slate-200 dark:border-slate-700">
                                    CÓDIGO
                                  </th>
                                  <th className="py-2 px-3 border-r border-slate-200 dark:border-slate-700">
                                    CLIENTE:
                                  </th>
                                  <th
                                    className="py-2 px-1 text-center border-r border-slate-200 dark:border-slate-700"
                                    title="Status de separação"
                                    aria-label="Status de separação"
                                  >
                                    <Check className="w-3.5 h-3.5 mx-auto text-slate-400 dark:text-slate-500 stroke-[2.5]" />
                                  </th>
                                  <th className="py-2 px-3 border-r border-slate-200 dark:border-slate-700">
                                    SEPARADOR:
                                  </th>
                                  <th className="py-2 pl-3 pr-0">
                                    <div className="flex items-center justify-between gap-1">
                                      <span>OBS:</span>
                                      <div className="flex items-center shrink-0">
                                        <span className="w-9 text-center text-[9px] font-black text-emerald-600 dark:text-emerald-400 border-l border-slate-200 dark:border-slate-700">
                                          SEP.
                                        </span>
                                        <span className="w-9 text-center text-[9px] font-black text-red-600 dark:text-red-400 border-l border-slate-200 dark:border-slate-700">
                                          PRIO.
                                        </span>
                                      </div>
                                    </div>
                                  </th>
                                </tr>
                              </thead>
                              <tbody>
                                {displayRowsWithIdx.length === 0 ? (
                                  <tr>
                                    <td
                                      colSpan={6}
                                      className="py-5 px-3 text-center text-xs text-slate-500"
                                    >
                                      {isEditingThis
                                        ? 'Nenhuma linha preenchida. Clique em "Adicionar linha" ou "Mostrar todas (60)".'
                                        : 'Sem linhas preenchidas.'}
                                    </td>
                                  </tr>
                                ) : (
                                  displayRowsWithIdx.map(({ row: r, idx }, displayIdx) => {
                                    const hasRowContent = Boolean(
                                      r.cliente.trim() || r.separador.trim() || String(r.obs ?? '').trim()
                                    );
                                    const isRowSeparado = Boolean(
                                      (r.cliente.trim() || r.separador.trim()) && r.separado
                                    );
                                    const isRowInSeparation = Boolean(
                                      r.separador.trim() && !r.separado
                                    );
                                    const isRowPriority = Boolean(r.prioridade);
                                    return (
                                      <tr
                                        key={r.pedido}
                                        className={`border-b border-slate-200/80 dark:border-slate-800 last:border-b-0 ${
                                          isRowPriority
                                            ? 'bg-red-50/85 dark:bg-red-950/35'
                                            : displayIdx % 2 === 0
                                            ? 'bg-slate-50 dark:bg-slate-800/40'
                                            : 'bg-white dark:bg-slate-900'
                                        }`}
                                      >
                                        <td
                                          className={`${
                                            isEditingThis ? 'h-9' : 'py-2'
                                          } px-2 text-center border-r border-slate-200/80 dark:border-slate-800 font-['JetBrains_Mono',monospace] tabular-nums text-xs font-bold ${
                                            isRowPriority
                                              ? 'text-red-600 dark:text-red-400 border-l-4 border-l-red-600'
                                              : 'text-slate-700 dark:text-slate-200'
                                          }`}
                                        >
                                          {r.pedido}
                                        </td>

                                        {isEditingThis ? (
                                          <td
                                            colSpan={2}
                                            className={`h-9 p-0 border-r border-slate-200/80 dark:border-slate-800 text-xs uppercase ${
                                              isRowPriority
                                                ? 'font-extrabold text-red-600 dark:text-red-400'
                                                : 'font-bold text-slate-900 dark:text-slate-100'
                                            }`}
                                          >
                                            <div className="relative flex items-center h-9 w-full">
                                              <input
                                                ref={el => {
                                                  historyClientInputRefs.current[idx] = el;
                                                }}
                                                type="text"
                                                list="controle-pedidos-clientes-list"
                                                aria-label={`Editar cliente pedido ${r.pedido}`}
                                                placeholder="Código - Nome do cliente"
                                                value={r.cliente}
                                                onFocus={() => setFocusedHistoryClientIdx(idx)}
                                                onBlur={() =>
                                                  setFocusedHistoryClientIdx(prev =>
                                                    prev === idx ? null : prev
                                                  )
                                                }
                                                onChange={e =>
                                                  handleHistoryDraftFieldChange(
                                                    idx,
                                                    'cliente',
                                                    e.target.value
                                                  )
                                                }
                                                className={`w-full h-9 pl-3 ${
                                                  hasRowContent ? 'pr-14' : 'pr-3'
                                                } bg-transparent text-xs uppercase ${
                                                  isRowPriority
                                                    ? 'font-extrabold text-red-600 dark:text-red-400'
                                                    : 'font-bold text-slate-900 dark:text-slate-100'
                                                } placeholder:normal-case placeholder:font-normal placeholder:text-slate-400 outline-none focus:bg-blue-50/70 dark:focus:bg-blue-950/40 focus:ring-1 focus:ring-inset focus:ring-blue-500/60 transition`}
                                              />
                                              <div className="absolute right-1 flex items-center gap-0.5">
                                                {r.cliente.trim() && focusedHistoryClientIdx !== idx && (
                                                  <button
                                                    type="button"
                                                    tabIndex={-1}
                                                    onClick={() => historyClientInputRefs.current[idx]?.focus()}
                                                    title={`Editar nome do cliente pedido ${r.pedido}`}
                                                    aria-label={`Editar nome do cliente pedido ${r.pedido}`}
                                                    className="h-6 w-6 rounded-md inline-flex items-center justify-center text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 transition cursor-pointer"
                                                  >
                                                    <Pencil className="w-3 h-3" />
                                                  </button>
                                                )}
                                                {hasRowContent && (
                                                  <button
                                                    type="button"
                                                    onClick={() => handleHistoryDraftClearRow(idx)}
                                                    title={`Limpar linha ${r.pedido}`}
                                                    aria-label={`Limpar linha ${r.pedido}`}
                                                    className="h-6 w-6 rounded-md inline-flex items-center justify-center text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer"
                                                  >
                                                    <Trash2 className="w-3 h-3" />
                                                  </button>
                                                )}
                                              </div>
                                            </div>
                                          </td>
                                        ) : (() => {
                                          const archivedNote = r.cliente.trim()
                                            ? archivedShortageNoteByHistoryPedido.get(`${item.id}:${r.pedido}`) || null
                                            : null;
                                          const maxHistoryClienteLen = isAdmin
                                            ? MAX_CLIENTE_DISPLAY_LENGTH_ADMIN
                                            : MAX_CLIENTE_DISPLAY_LENGTH;
                                          const splitHistory = splitClienteCodeAndName(r.cliente);
                                          const historyClienteNameRaw = splitHistory.hasCode
                                            ? splitHistory.name
                                            : r.cliente;
                                          const displayHistoryClienteName = formatClienteDisplay(
                                            historyClienteNameRaw,
                                            maxHistoryClienteLen,
                                            historyDuplicateSeqs[idx] || 0
                                          );
                                          return (
                                            <>
                                              <td
                                                className={`py-2 px-1.5 text-center align-middle border-r border-slate-200/80 dark:border-slate-800 font-['JetBrains_Mono',monospace] tabular-nums text-xs font-bold ${
                                                  isRowPriority
                                                    ? 'text-red-600 dark:text-red-400'
                                                    : 'text-slate-800 dark:text-slate-200'
                                                }`}
                                              >
                                                {splitHistory.hasCode ? (
                                                  archivedNote ? (
                                                    <button
                                                      type="button"
                                                      onClick={() =>
                                                        handleOpenShortageModal(r.pedido, r.cliente, {
                                                          historyId: item.id,
                                                          dateKey: item.dateKey
                                                        })
                                                      }
                                                      title={`Observação dos separadores: ${archivedNote.note}`}
                                                      aria-label={`Ver observação do pedido ${r.pedido}`}
                                                      className="inline-flex items-center justify-center gap-1 rounded px-1.5 py-0.5 max-w-full bg-amber-100 dark:bg-amber-950/80 text-amber-900 dark:text-amber-200 ring-1 ring-amber-300/80 dark:ring-amber-700/80 cursor-pointer"
                                                    >
                                                      <span className="truncate">{splitHistory.code}</span>
                                                      <span className="relative inline-flex items-center justify-center shrink-0">
                                                        <MessageSquareWarning className="w-3 h-3 text-amber-600 dark:text-amber-400" />
                                                        <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-rose-500" />
                                                      </span>
                                                    </button>
                                                  ) : (
                                                    <span className="block truncate">{splitHistory.code}</span>
                                                  )
                                                ) : archivedNote ? (
                                                  <button
                                                    type="button"
                                                    onClick={() =>
                                                      handleOpenShortageModal(r.pedido, r.cliente, {
                                                        historyId: item.id,
                                                        dateKey: item.dateKey
                                                      })
                                                    }
                                                    title={`Observação dos separadores: ${archivedNote.note}`}
                                                    aria-label={`Ver observação do pedido ${r.pedido}`}
                                                    className="relative inline-flex items-center justify-center w-5 h-5 rounded bg-amber-100 dark:bg-amber-950/80 text-amber-600 dark:text-amber-400 ring-1 ring-amber-300/80 dark:ring-amber-700/80 cursor-pointer"
                                                  >
                                                    <MessageSquareWarning className="w-3 h-3" />
                                                    <span className="absolute -top-0.5 -right-0.5 w-1.5 h-1.5 rounded-full bg-rose-500" />
                                                  </button>
                                                ) : null}
                                              </td>
                                              <td
                                                className={`py-2 px-3 border-r border-slate-200/80 dark:border-slate-800 text-xs uppercase ${
                                                  isRowPriority
                                                    ? 'font-extrabold text-red-600 dark:text-red-400'
                                                    : 'font-bold text-slate-900 dark:text-slate-100'
                                                }`}
                                              >
                                                <span
                                                  className="block truncate"
                                                  title={
                                                    historyClienteNameRaw.length > maxHistoryClienteLen ||
                                                    (historyDuplicateSeqs[idx] || 0) > 0
                                                      ? r.cliente
                                                      : undefined
                                                  }
                                                >
                                                  {displayHistoryClienteName}
                                                </span>
                                              </td>
                                            </>
                                          );
                                        })()}

                                        <td className="px-1 text-center align-middle border-r border-slate-200/80 dark:border-slate-800">
                                          {isRowSeparado ? (
                                            <span
                                              title={r.separador ? `Separado: ${r.separador}` : 'Pedido separado'}
                                              aria-label="Pedido separado"
                                              className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-emerald-500 text-white shadow-xs"
                                            >
                                              <Check className="w-3 h-3 stroke-[3]" />
                                            </span>
                                          ) : isRowInSeparation ? (
                                            <span
                                              title={`Em separação: ${r.separador}`}
                                              aria-label="Pedido em separação"
                                              className="inline-flex items-center justify-center w-5 h-5 rounded-full bg-amber-500 text-white shadow-xs"
                                            >
                                              <Loader2 className="w-3 h-3 motion-safe:animate-spin stroke-[2.75]" />
                                            </span>
                                          ) : null}
                                        </td>

                                        {(() => {
                                          const sepColor = getSeparatorColor(r.separador);
                                          const sepTextClass = sepColor
                                            ? `${sepColor.text} font-bold`
                                            : 'text-slate-700 dark:text-slate-300 font-semibold';
                                          return (
                                            <td
                                              className={`${
                                                isEditingThis ? 'h-9 p-0' : 'py-2 px-3 truncate'
                                              } border-r border-slate-200/80 dark:border-slate-800 text-xs uppercase ${sepTextClass}`}
                                            >
                                              {isEditingThis ? (
                                                <input
                                                  type="text"
                                                  list="controle-pedidos-separadores-list"
                                                  aria-label={`Editar separador pedido ${r.pedido}`}
                                                  value={r.separador}
                                                  onChange={e =>
                                                    handleHistoryDraftFieldChange(
                                                      idx,
                                                      'separador',
                                                      e.target.value
                                                    )
                                                  }
                                                  className={`w-full h-9 px-3 bg-transparent text-xs uppercase outline-none focus:bg-blue-50/70 dark:focus:bg-blue-950/40 focus:ring-1 focus:ring-inset focus:ring-blue-500/60 transition ${sepTextClass}`}
                                                />
                                              ) : (
                                                r.separador
                                              )}
                                            </td>
                                          );
                                        })()}

                                        <td
                                          className={`${
                                            isEditingThis ? 'h-9 p-0' : 'p-0'
                                          } text-xs font-medium uppercase text-slate-600 dark:text-slate-300`}
                                        >
                                          <div className={`flex items-center w-full ${isEditingThis ? 'h-9' : 'min-h-[32px]'}`}>
                                            <div className="flex-1 min-w-0">
                                              {isEditingThis ? (
                                                <input
                                                  type="text"
                                                  aria-label={`Editar observação pedido ${r.pedido}`}
                                                  value={r.obs || ''}
                                                  onChange={e =>
                                                    handleHistoryDraftFieldChange(
                                                      idx,
                                                      'obs',
                                                      e.target.value
                                                    )
                                                  }
                                                  className="w-full h-9 px-3 bg-transparent text-xs font-medium uppercase text-slate-700 dark:text-slate-300 outline-none focus:bg-blue-50/70 dark:focus:bg-blue-950/40 focus:ring-1 focus:ring-inset focus:ring-blue-500/60 transition"
                                                />
                                              ) : (
                                                <div className="py-2 px-3 truncate">
                                                  {r.obs || ''}
                                                </div>
                                              )}
                                            </div>
                                            <label
                                              title={
                                                isRowSeparado
                                                  ? 'Pedido confirmado como separado'
                                                  : 'Marcar pedido como separado (exibe ícone verde)'
                                              }
                                              className={`w-9 shrink-0 self-stretch border-l border-slate-200/80 dark:border-slate-800 inline-flex items-center justify-center ${
                                                isEditingThis && (r.cliente.trim() || r.separador.trim())
                                                  ? 'cursor-pointer hover:bg-emerald-50/70 dark:hover:bg-emerald-950/40'
                                                  : ''
                                              }`}
                                            >
                                              <input
                                                type="checkbox"
                                                checked={isRowSeparado}
                                                disabled={!isEditingThis || (!r.cliente.trim() && !r.separador.trim())}
                                                onChange={e =>
                                                  handleHistoryDraftSeparadoToggle(idx, e.target.checked)
                                                }
                                                aria-label={`Separado pedido ${r.pedido}`}
                                                className="w-3.5 h-3.5 accent-emerald-600 cursor-pointer disabled:cursor-default disabled:opacity-45"
                                              />
                                            </label>
                                            <label
                                              title={
                                                isRowPriority
                                                  ? 'Pedido marcado como prioridade'
                                                  : 'Marcar cliente como prioridade (vermelho)'
                                              }
                                              className={`w-9 shrink-0 self-stretch border-l border-slate-200/80 dark:border-slate-800 inline-flex items-center justify-center ${
                                                isEditingThis
                                                  ? 'cursor-pointer hover:bg-red-50/70 dark:hover:bg-red-950/40'
                                                  : ''
                                              }`}
                                            >
                                              <input
                                                type="checkbox"
                                                checked={isRowPriority}
                                                disabled={!isEditingThis}
                                                onChange={e =>
                                                  handleHistoryDraftPriorityToggle(idx, e.target.checked)
                                                }
                                                aria-label={`Prioridade pedido ${r.pedido}`}
                                                className="w-3.5 h-3.5 accent-red-600 cursor-pointer disabled:cursor-default"
                                              />
                                            </label>
                                          </div>
                                        </td>
                                      </tr>
                                    );
                                  })
                                )}
                              </tbody>
                            </table>
                          </div>
                        </div>
                      )}
                    </div>
                  );
                })}
              </div>
            )}
          </section>
        )}
        </div>
      </div>

      {/* QR Code & Public Link Modal (ADM) */}
      {showQrModal && (
        <div className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4">
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <QrCode className="w-4 h-4 text-blue-600 dark:text-blue-400" />
                <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                  QR Code da Lista de Pedidos
                </h3>
              </div>
              <button
                type="button"
                onClick={() => setShowQrModal(false)}
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-6 flex flex-col items-center text-center space-y-4">
              <div className="p-4 bg-white rounded-xl border border-slate-200">
                <QRCode value={publicUrl} size={184} />
              </div>

              <div className="space-y-1">
                <p className="text-xs font-semibold text-slate-800 dark:text-slate-100">
                  Acesso público sem login (somente leitura)
                </p>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Este mesmo QR Code é impresso automaticamente na ficha de identificação do cliente.
                </p>
              </div>

              <div className="w-full px-3 py-2 rounded-xl bg-slate-100 dark:bg-slate-800 text-[11px] font-['JetBrains_Mono',monospace] text-slate-700 dark:text-slate-300 break-all">
                {publicUrl}
              </div>

              <div className="w-full grid grid-cols-2 gap-2 pt-1">
                <button
                  type="button"
                  onClick={handleCopyPublicLink}
                  className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-bold text-slate-700 dark:text-slate-200 inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  {copiedLink ? <Check className="w-3.5 h-3.5 text-emerald-600" /> : <Copy className="w-3.5 h-3.5" />}
                  <span>{copiedLink ? 'Copiado' : 'Copiar Link'}</span>
                </button>
                <a
                  href={publicUrl}
                  className="h-9 px-3 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold inline-flex items-center justify-center gap-1.5 cursor-pointer"
                >
                  <ExternalLink className="w-3.5 h-3.5" />
                  <span>Abrir Lista</span>
                </a>
              </div>
            </div>
          </div>
        </div>
      )}
      {/* Floating Client Lookup Dropdown for manual CÓDIGO entry */}
      {isAdmin && codePickerPos && focusedCodeRowIndex === codePickerPos.index && (
        <div
          ref={codeDropdownRef}
          role="listbox"
          aria-label="Buscar cliente por código"
          style={{
            position: 'fixed',
            left: `${codePickerPos.left}px`,
            width: `${codePickerPos.width}px`,
            ...(codePickerPos.top !== undefined
              ? { top: `${codePickerPos.top}px` }
              : { bottom: `${codePickerPos.bottom}px` })
          }}
          className="z-50 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-80"
        >
          <div className="px-3 py-2 border-b border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
              {codeDraft.trim()
                ? `Buscar código · Pedido #${displayedOrderData.rows[codePickerPos.index]?.pedido}`
                : `Clientes recentes · Pedido #${displayedOrderData.rows[codePickerPos.index]?.pedido}`}
            </span>
            {codeDraft.trim() && (
              <span className="text-[10px] font-semibold text-blue-600 dark:text-blue-400 shrink-0">
                {codeLookupMatches.length} encontrado{codeLookupMatches.length === 1 ? '' : 's'}
              </span>
            )}
          </div>
          {codeLookupMatches.length > 0 ? (
            <div className="overflow-y-auto divide-y divide-slate-100 dark:divide-slate-800">
              {codeLookupMatches.map((entry, idx) => {
                const isHighlighted = idx === codeHighlightIndex;
                const normDraft = codeDraft.trim().toLowerCase().replace(/[^a-z0-9]/g, '');
                const isExact = Boolean(normDraft && entry.normCode === normDraft);
                return (
                  <button
                    key={`${entry.code}-${entry.name}`}
                    type="button"
                    role="option"
                    aria-selected={isHighlighted}
                    onMouseDown={e => e.preventDefault()}
                    onMouseEnter={() => setCodeHighlightIndex(idx)}
                    onClick={() =>
                      applyClientMatchToRow(codePickerPos.index, entry, {
                        advanceNext: false,
                        showToast: true
                      })
                    }
                    className={`w-full px-3 py-2 text-left transition flex items-start justify-between gap-2 cursor-pointer ${
                      isHighlighted
                        ? 'bg-blue-50 dark:bg-blue-950/60'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/70'
                    }`}
                  >
                    <div className="min-w-0 flex-1">
                      <div className="flex items-center gap-1.5">
                        {entry.code && (
                          <span className="font-['JetBrains_Mono',monospace] tabular-nums text-[11px] font-extrabold text-blue-700 dark:text-blue-300 bg-blue-50 dark:bg-blue-950/80 border border-blue-200/80 dark:border-blue-800/80 rounded px-1.5 py-0.5 shrink-0">
                            {entry.code}
                          </span>
                        )}
                        <span className="text-xs font-bold uppercase text-slate-900 dark:text-slate-100 truncate">
                          {entry.name}
                        </span>
                      </div>
                      {(entry.fantasia || entry.bairro) && (
                        <div className="mt-0.5 text-[10px] text-slate-500 dark:text-slate-400 truncate">
                          {[entry.fantasia, entry.bairro].filter(Boolean).join(' · ')}
                        </div>
                      )}
                    </div>
                    {isExact && (
                      <span className="text-[9px] font-extrabold uppercase tracking-wider text-emerald-700 dark:text-emerald-300 bg-emerald-50 dark:bg-emerald-950/70 border border-emerald-200 dark:border-emerald-800 rounded px-1.5 py-0.5 shrink-0 self-center">
                        Exato
                      </span>
                    )}
                  </button>
                );
              })}
            </div>
          ) : (
            <div className="px-3 py-3 text-xs text-slate-500 dark:text-slate-400">
              {indexedCodeClients.length === 0
                ? 'Base de clientes indisponível. Pressione Enter para manter o código manual.'
                : codeDraft.trim()
                ? 'Nenhum cliente encontrado para este código. Pressione Enter para manter manual e preencher o cliente.'
                : 'Digite o código do cliente para buscar e preencher automaticamente.'}
            </div>
          )}
        </div>
      )}
      {/* Floating Separator Options Dropdown (ADM assigns directly; non-admin requests separation) */}
      {openSepPicker && (
        <div
          ref={sepDropdownRef}
          role="listbox"
          aria-label={isAdmin ? 'Separadores salvos' : 'Solicitar separação'}
          style={{
            position: 'fixed',
            left: `${openSepPicker.left}px`,
            width: `${openSepPicker.width}px`,
            ...(openSepPicker.top !== undefined
              ? { top: `${openSepPicker.top}px` }
              : { bottom: `${openSepPicker.bottom}px` })
          }}
          className="z-50 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden flex flex-col max-h-80"
        >
          <div className="px-3 py-2 border-b border-slate-100 dark:border-slate-800 bg-slate-50/80 dark:bg-slate-950/60 flex items-center justify-between gap-2">
            <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 truncate">
              {isAdmin
                ? `Separadores salvos (${savedSeparators.length})`
                : `Solicitar · Pedido #${displayedOrderData.rows[openSepPicker.index]?.pedido}`}
            </span>
            {isAdmin && activePickerValue && (
              <button
                type="button"
                onMouseDown={e => e.preventDefault()}
                onClick={() => handleSelectSavedSeparator(openSepPicker.index, '')}
                className="text-[10px] font-semibold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer shrink-0"
              >
                Limpar
              </button>
            )}
            {!isAdmin && (
              <button
                type="button"
                onClick={() => setOpenSepPicker(null)}
                aria-label="Fechar opções"
                className="text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer shrink-0"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          {!isAdmin && activePickerPendingRequest && (
            <div className="px-3 py-2 bg-amber-50/90 dark:bg-amber-950/40 border-b border-amber-200/80 dark:border-amber-800/70 flex items-center gap-1.5 text-[11px] font-semibold text-amber-800 dark:text-amber-200">
              <Clock className="w-3.5 h-3.5 text-amber-600 dark:text-amber-400 shrink-0" />
              <span className="truncate">
                Pendente: <strong>{activePickerPendingRequest.separador}</strong> (aguardando ADM)
              </span>
            </div>
          )}

          {isAdmin && canQuickSaveTyped && (
            <button
              type="button"
              disabled={separatorBusy}
              onMouseDown={e => e.preventDefault()}
              onClick={() => handleQuickSaveSeparator(activePickerValue, openSepPicker.index)}
              className="w-full px-3 py-2 text-left text-xs font-bold text-blue-700 dark:text-blue-300 bg-blue-50/80 dark:bg-blue-950/50 hover:bg-blue-100 dark:hover:bg-blue-900/50 border-b border-blue-100 dark:border-blue-900/60 flex items-center gap-1.5 transition cursor-pointer"
            >
              {separatorBusy ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin shrink-0" />
              ) : (
                <Plus className="w-3.5 h-3.5 shrink-0" />
              )}
              <span className="truncate">Salvar &ldquo;{activePickerValue}&rdquo; na lista</span>
            </button>
          )}

          {isAdmin && savedSeparators.length > 0 && (
            <div className="px-3 py-1.5 bg-slate-50/50 dark:bg-slate-950/30 border-b border-slate-100 dark:border-slate-800/80 flex items-center justify-between gap-2 text-[9.5px] font-semibold text-slate-500 dark:text-slate-400">
              <span>Nº ordem · Entrada / Saída fixa (auto-ajuste da fila)</span>
              {(savingOrderName !== null ||
                savingEntryKey !== null ||
                savingDepartureKey !== null) && (
                <span className="inline-flex items-center gap-1 text-blue-600 dark:text-blue-400 shrink-0">
                  <Loader2 className="w-2.5 h-2.5 animate-spin" />
                  Salvando...
                </span>
              )}
            </div>
          )}

          <div className="overflow-y-auto py-1 flex-1">
            {pickerOptions.length === 0 ? (
              <div className="px-3 py-4 text-xs text-slate-500 dark:text-slate-400 text-center">
                {savedSeparators.length === 0
                  ? isAdmin
                    ? 'Nenhum nome cadastrado ainda.'
                    : 'Nenhum separador cadastrado pelo administrador ainda.'
                  : 'Nenhum nome salvo corresponde à busca.'}
              </div>
            ) : (
              pickerOptions.map(name => {
                const isSelected = isAdmin
                  ? activePickerValue === name
                  : activePickerPendingRequest?.separador === name;
                const sepColor = getSeparatorColor(name);
                const isRemovingThis = removingSeparator === name;
                const parsedEntry = parseSeparatorQueueEntry(name);
                const shiftKey = parsedEntry.displayName || name;
                const shiftInfo = getSeparatorShiftStatus(name, {
                  entries: separatorEntries,
                  departures: separatorDepartures,
                  nowMinutes: nowSaoPauloMinutes
                });
                const isSavingThisEntry = savingEntryKey === shiftKey;
                const isSavingThisDep = savingDepartureKey === shiftKey;
                const isBlockedThis = isSeparatorBlocked(name, blockedSeparators);
                const isSavingThisBlock = savingBlockedKey === shiftKey;
                const savedNumStr =
                  parsedEntry.orderNumber !== null ? String(parsedEntry.orderNumber) : '';
                const draftOrderValue =
                  name in dropdownOrderDrafts ? dropdownOrderDrafts[name] : savedNumStr;
                const isOrderDirty =
                  draftOrderValue.replace(/\D/g, '').trim() !== savedNumStr;
                const isSavingThisOrder = savingOrderName === name;
                return (
                  <div
                    key={name}
                    className={`w-full flex items-center transition ${
                      isSelected
                        ? isAdmin
                          ? 'bg-blue-50 dark:bg-blue-950/60'
                          : 'bg-amber-50 dark:bg-amber-950/50'
                        : 'hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {isAdmin && (
                      <div
                        className="pl-2 pr-0.5 flex items-center gap-0.5 shrink-0"
                        onClick={e => e.stopPropagation()}
                      >
                        <input
                          type="text"
                          inputMode="numeric"
                          pattern="[0-9]*"
                          maxLength={3}
                          value={draftOrderValue}
                          disabled={isSavingThisOrder || isRemovingThis || savingOrderName !== null}
                          onChange={e => {
                            const digits = e.target.value.replace(/\D/g, '').slice(0, 3);
                            setDropdownOrderDrafts(prev => ({ ...prev, [name]: digits }));
                          }}
                          onKeyDown={e => {
                            if (e.key === 'Enter') {
                              e.preventDefault();
                              e.stopPropagation();
                              skipBlurOrderSaveRef.current[name] = true;
                              void handleUpdateSeparatorOrder(name, draftOrderValue);
                              e.currentTarget.blur();
                            } else if (e.key === 'Escape') {
                              e.preventDefault();
                              e.stopPropagation();
                              skipBlurOrderSaveRef.current[name] = true;
                              setDropdownOrderDrafts(prev => {
                                const next = { ...prev };
                                delete next[name];
                                return next;
                              });
                              e.currentTarget.blur();
                            }
                          }}
                          onBlur={() => {
                            if (skipBlurOrderSaveRef.current[name]) {
                              delete skipBlurOrderSaveRef.current[name];
                              return;
                            }
                            if (isOrderDirty) {
                              void handleUpdateSeparatorOrder(name, draftOrderValue);
                            }
                          }}
                          placeholder="Nº"
                          title={`Ajustar ordem manual de ${parsedEntry.displayName} (1, 2, 3...)`}
                          aria-label={`Ordem na fila para ${parsedEntry.displayName}`}
                          className={`w-9 h-7 rounded-md border text-center font-['JetBrains_Mono',monospace] tabular-nums text-[11px] font-bold outline-none transition ${
                            isOrderDirty
                              ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-200'
                              : parsedEntry.orderNumber !== null
                              ? 'border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-900 dark:text-slate-100'
                              : 'border-dashed border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-900 text-slate-500 dark:text-slate-400'
                          } focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 disabled:opacity-60`}
                        />
                        {isOrderDirty && (
                          <button
                            type="button"
                            disabled={isSavingThisOrder}
                            onMouseDown={e => e.preventDefault()}
                            onClick={e => {
                              e.stopPropagation();
                              void handleUpdateSeparatorOrder(name, draftOrderValue);
                            }}
                            title={`Salvar ordem ${draftOrderValue || 'sem número'} para ${parsedEntry.displayName}`}
                            aria-label={`Salvar ordem de ${parsedEntry.displayName}`}
                            className="h-6 w-6 rounded-md bg-emerald-600 hover:bg-emerald-700 text-white inline-flex items-center justify-center shrink-0 cursor-pointer disabled:opacity-60 transition"
                          >
                            {isSavingThisOrder ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Check className="w-3 h-3 stroke-[3]" />
                            )}
                          </button>
                        )}
                      </div>
                    )}
                    <button
                      type="button"
                      role="option"
                      aria-selected={isSelected}
                      disabled={
                        (!isAdmin && requestingPedido !== null) ||
                        isRemovingThis ||
                        isSavingThisOrder
                      }
                      onMouseDown={e => e.preventDefault()}
                      onClick={() => {
                        if (isAdmin) {
                          handleSelectSavedSeparator(openSepPicker.index, name);
                        } else {
                          void handlePublicRequestSeparator(openSepPicker.index, name);
                        }
                      }}
                      className={`flex-1 min-w-0 ${
                        isAdmin ? 'px-2' : 'px-3'
                      } py-2.5 sm:py-2 text-left text-xs font-bold uppercase flex items-center justify-between gap-2 cursor-pointer disabled:opacity-60`}
                    >
                      <span className="inline-flex items-center gap-2 min-w-0">
                        <span
                          className={`w-2 h-2 rounded-full shrink-0 ${
                            isBlockedThis ? 'bg-rose-500' : sepColor?.dot || 'bg-slate-400'
                          }`}
                          aria-hidden="true"
                        />
                        <span
                          className={`truncate ${
                            isBlockedThis
                              ? 'text-slate-400 dark:text-slate-500 line-through'
                              : sepColor?.text || 'text-slate-800 dark:text-slate-200'
                          }`}
                        >
                          {isAdmin ? parsedEntry.displayName : name}
                        </span>
                        {isBlockedThis ? (
                          <span className="text-[8.5px] font-bold px-1 py-0.5 rounded bg-rose-100 dark:bg-rose-950/70 text-rose-700 dark:text-rose-300 shrink-0 normal-case inline-flex items-center gap-0.5">
                            <Lock className="w-2.5 h-2.5" />
                            Bloq.
                          </span>
                        ) : shiftInfo.beforeEntry && shiftInfo.entryTime ? (
                          <span className="text-[8.5px] font-bold px-1 py-0.5 rounded bg-sky-100 dark:bg-sky-950/70 text-sky-700 dark:text-sky-300 shrink-0 normal-case">
                            Entra {shiftInfo.entryTime}
                          </span>
                        ) : shiftInfo.pastDeparture && shiftInfo.departureTime ? (
                          <span className="text-[8.5px] font-bold px-1 py-0.5 rounded bg-slate-200 dark:bg-slate-700 text-slate-600 dark:text-slate-300 shrink-0 normal-case">
                            Saiu {shiftInfo.departureTime}
                          </span>
                        ) : preSeparatorQueueData.busySeparators.includes(name) ? (
                          <span className="text-[9px] font-bold px-1 py-0.5 rounded bg-amber-100 dark:bg-amber-950/70 text-amber-700 dark:text-amber-300 shrink-0 normal-case">
                            Em sep.
                          </span>
                        ) : preSeparatorQueueData.queue.includes(name) ? (
                          <span className="text-[9px] font-bold px-1 py-0.5 rounded bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300 shrink-0 normal-case">
                            {preSeparatorQueueData.queue.indexOf(name) + 1}º fila
                          </span>
                        ) : null}
                      </span>
                      {isSelected && (
                        isAdmin ? (
                          <Check className="w-3.5 h-3.5 shrink-0 text-blue-600 dark:text-blue-400" />
                        ) : (
                          <Clock className="w-3.5 h-3.5 shrink-0 text-amber-600 dark:text-amber-400" />
                        )
                      )}
                    </button>
                    {isAdmin && (
                      <div
                        className="flex items-center gap-0.5 pr-1 shrink-0"
                        onClick={e => e.stopPropagation()}
                      >
                        <button
                          type="button"
                          disabled={
                            isSavingThisBlock ||
                            savingBlockedKey !== null ||
                            isRemovingThis ||
                            separatorBusy
                          }
                          onMouseDown={e => e.preventDefault()}
                          onClick={e => {
                            e.stopPropagation();
                            void handleToggleBlockSeparator(name);
                          }}
                          title={
                            isBlockedThis
                              ? `Desbloquear ${parsedEntry.displayName} (voltar para a fila)`
                              : `Bloquear ${parsedEntry.displayName} (deixar fora da fila)`
                          }
                          aria-label={
                            isBlockedThis
                              ? `Desbloquear ${parsedEntry.displayName}`
                              : `Bloquear ${parsedEntry.displayName}`
                          }
                          aria-pressed={isBlockedThis}
                          className={`h-7 w-7 rounded-md inline-flex items-center justify-center border transition cursor-pointer shrink-0 disabled:opacity-50 ${
                            isBlockedThis
                              ? 'border-rose-300 dark:border-rose-700 bg-rose-50 dark:bg-rose-950/70 text-rose-600 dark:text-rose-300 hover:bg-rose-100 dark:hover:bg-rose-900/70'
                              : 'border-slate-200 dark:border-slate-700 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:border-rose-200 dark:hover:border-rose-800 hover:bg-rose-50/60 dark:hover:bg-rose-950/40'
                          }`}
                        >
                          {isSavingThisBlock ? (
                            <Loader2 className="w-3 h-3 animate-spin" />
                          ) : isBlockedThis ? (
                            <Lock className="w-3.5 h-3.5" />
                          ) : (
                            <Unlock className="w-3.5 h-3.5" />
                          )}
                        </button>
                        <label
                          className="inline-flex items-center gap-0.5"
                          title={
                            shiftInfo.entryTime
                              ? `Horário de entrada de ${parsedEntry.displayName}: ${shiftInfo.entryTime} (apague para remover)`
                              : `Definir horário de entrada para ${parsedEntry.displayName}`
                          }
                        >
                          <span className="text-[8.5px] font-bold text-slate-400 select-none">E</span>
                          <input
                            type="time"
                            value={shiftInfo.entryTime || ''}
                            disabled={
                              isSavingThisEntry ||
                              isSavingThisDep ||
                              isRemovingThis ||
                              savingEntryKey !== null ||
                              savingDepartureKey !== null
                            }
                            onChange={e => {
                              void handleUpdateSeparatorEntry(name, e.target.value);
                            }}
                            aria-label={`Horário de entrada para ${parsedEntry.displayName}`}
                            className={`w-[64px] h-7 px-1 rounded-md border text-[9.5px] font-['JetBrains_Mono',monospace] tabular-nums font-semibold outline-none transition ${
                              shiftInfo.beforeEntry
                                ? 'border-sky-300 dark:border-sky-700 bg-sky-50/80 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300'
                                : shiftInfo.entryTime
                                ? 'border-emerald-300 dark:border-emerald-700 bg-emerald-50/60 dark:bg-emerald-950/35 text-emerald-700 dark:text-emerald-300'
                                : 'border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-400'
                            } focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 disabled:opacity-60`}
                          />
                        </label>
                        <label
                          className="inline-flex items-center gap-0.5"
                          title={
                            shiftInfo.departureTime
                              ? `Horário de saída fixo de ${parsedEntry.displayName}: ${shiftInfo.departureTime} (apague para remover)`
                              : `Definir horário de saída fixo para ${parsedEntry.displayName}`
                          }
                        >
                          <span className="text-[8.5px] font-bold text-slate-400 select-none">S</span>
                          <input
                            type="time"
                            value={shiftInfo.departureTime || ''}
                            disabled={
                              isSavingThisEntry ||
                              isSavingThisDep ||
                              isRemovingThis ||
                              savingEntryKey !== null ||
                              savingDepartureKey !== null
                            }
                            onChange={e => {
                              void handleUpdateSeparatorDeparture(name, e.target.value);
                            }}
                            aria-label={`Horário de saída fixo para ${parsedEntry.displayName}`}
                            className={`w-[64px] h-7 px-1 rounded-md border text-[9.5px] font-['JetBrains_Mono',monospace] tabular-nums font-semibold outline-none transition ${
                              shiftInfo.pastDeparture
                                ? 'border-slate-300 dark:border-slate-600 bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400'
                                : shiftInfo.departureTime
                                ? 'border-blue-300 dark:border-blue-700 bg-blue-50/70 dark:bg-blue-950/40 text-blue-700 dark:text-blue-300'
                                : 'border-dashed border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 text-slate-400'
                            } focus:border-blue-500 focus:ring-2 focus:ring-blue-500/20 disabled:opacity-60`}
                          />
                        </label>
                        <button
                          type="button"
                          disabled={
                            removingSeparator !== null ||
                            isSavingThisOrder ||
                            isSavingThisEntry ||
                            isSavingThisDep
                          }
                          onMouseDown={e => e.preventDefault()}
                          onClick={e => {
                            e.stopPropagation();
                            void handleDeleteSeparator(name);
                          }}
                          title={`Excluir ${name}`}
                          aria-label={`Excluir separador ${name}`}
                          className="h-7 w-7 rounded-lg inline-flex items-center justify-center shrink-0 text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/60 transition cursor-pointer disabled:opacity-50"
                        >
                          {isRemovingThis ? (
                            <Loader2 className="w-3.5 h-3.5 animate-spin" />
                          ) : (
                            <Trash2 className="w-3.5 h-3.5" />
                          )}
                        </button>
                      </div>
                    )}
                  </div>
                );
              })
            )}
          </div>

          {isAdmin ? (
            <div className="border-t border-slate-100 dark:border-slate-800 p-1.5 bg-slate-50/70 dark:bg-slate-950/40">
              <button
                type="button"
                onMouseDown={e => e.preventDefault()}
                onClick={() => handleOpenSeparatorsModal(openSepPicker.index)}
                className="w-full h-8 px-2.5 rounded-lg bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 hover:border-blue-300 dark:hover:border-blue-700 hover:text-blue-700 dark:hover:text-blue-300 text-xs font-bold text-slate-700 dark:text-slate-200 inline-flex items-center justify-center gap-1.5 transition cursor-pointer"
              >
                <UserPlus className="w-3.5 h-3.5" />
                <span>Criar / Gerenciar nomes</span>
              </button>
            </div>
          ) : (
            <div className="border-t border-slate-100 dark:border-slate-800 px-3 py-2 bg-slate-50/70 dark:bg-slate-950/40 space-y-1.5">
              {activePickerPendingRequest && (
                <button
                  type="button"
                  disabled={requestingPedido !== null}
                  onMouseDown={e => e.preventDefault()}
                  onClick={() => void handlePublicCancelRequest(openSepPicker.index)}
                  className="w-full h-7 px-2.5 rounded-lg border border-rose-200 dark:border-rose-800 bg-white dark:bg-slate-900 hover:bg-rose-50 dark:hover:bg-rose-950/50 text-rose-600 dark:text-rose-400 text-[11px] font-bold transition cursor-pointer disabled:opacity-60"
                >
                  Cancelar solicitação
                </button>
              )}
              <p className="text-[10px] leading-snug text-slate-500 dark:text-slate-400 text-center">
                A marcação fica pendente até o administrador aceitar.
              </p>
            </div>
          )}
        </div>
      )}

      {/* Manage Saved Separators Modal (ADM) */}
      {isAdmin && showSeparatorsModal && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4"
          onMouseDown={e => {
            if (e.target === e.currentTarget && !separatorBusy) {
              setShowSeparatorsModal(false);
              setTargetRowForModal(null);
            }
          }}
        >
          <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden flex flex-col max-h-[85vh]">
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                  <UserPlus className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3 className="text-sm font-bold text-slate-900 dark:text-white leading-tight truncate">
                    Separadores Salvos
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    {targetRowForModal !== null
                      ? `Ao selecionar, será preenchido no Pedido Nº ${orderData.rows[targetRowForModal]?.pedido}`
                      : 'Exibidos como opções ao clicar na coluna SEPARADOR'}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => {
                  setShowSeparatorsModal(false);
                  setTargetRowForModal(null);
                }}
                aria-label="Fechar"
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4 overflow-y-auto">
              <form onSubmit={handleCreateSeparator} className="space-y-2">
                <div className="flex flex-wrap sm:flex-nowrap items-center gap-2">
                  <input
                    type="number"
                    min={1}
                    max={999}
                    inputMode="numeric"
                    value={newSeparatorNumber}
                    onChange={e => {
                      setNewSeparatorNumber(e.target.value);
                      if (separatorModalError) setSeparatorModalError(null);
                    }}
                    placeholder="Nº"
                    title="Número de ordem na fila (opcional)"
                    aria-label="Número de ordem do separador"
                    className="w-14 h-10 px-1.5 text-center rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-['JetBrains_Mono',monospace] font-bold text-slate-900 dark:text-slate-100 placeholder:text-slate-400 outline-none focus:bg-white dark:focus:bg-slate-800 focus:border-blue-500 transition shrink-0"
                  />
                  <input
                    type="text"
                    autoFocus
                    value={newSeparatorInput}
                    onChange={e => {
                      setNewSeparatorInput(e.target.value.toUpperCase());
                      if (separatorModalError) setSeparatorModalError(null);
                    }}
                    maxLength={80}
                    placeholder="Nome (ex: MARCOS ou #LOJA)"
                    className="flex-1 min-w-[120px] h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs font-semibold uppercase text-slate-900 dark:text-slate-100 placeholder:normal-case placeholder:font-normal placeholder:text-slate-400 outline-none focus:bg-white dark:focus:bg-slate-800 focus:border-blue-500 transition"
                  />
                  <button
                    type="submit"
                    disabled={separatorBusy}
                    className="h-10 px-3.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-xs font-bold inline-flex items-center gap-1.5 whitespace-nowrap shrink-0 cursor-pointer transition"
                  >
                    {separatorBusy ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Plus className="w-3.5 h-3.5" />
                    )}
                    <span>Salvar</span>
                  </button>
                </div>
                <div className="flex flex-wrap items-center gap-2">
                  <label className="inline-flex items-center gap-1.5 text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">
                    <span>Ent.</span>
                    <input
                      type="time"
                      value={newSeparatorEntry}
                      onChange={e => setNewSeparatorEntry(e.target.value)}
                      title="Horário de entrada (opcional — só entra na fila a partir deste horário)"
                      aria-label="Horário de entrada do separador"
                      className="w-[88px] h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[11px] font-['JetBrains_Mono',monospace] tabular-nums font-semibold text-slate-900 dark:text-slate-100 outline-none focus:bg-white dark:focus:bg-slate-800 focus:border-blue-500 transition shrink-0"
                    />
                  </label>
                  <label className="inline-flex items-center gap-1.5 text-[10.5px] font-semibold text-slate-600 dark:text-slate-300">
                    <span>Saí.</span>
                    <input
                      type="time"
                      value={newSeparatorDeparture}
                      onChange={e => setNewSeparatorDeparture(e.target.value)}
                      title="Horário de saída fixo (opcional — sai automaticamente da fila após este horário)"
                      aria-label="Horário de saída fixo do separador"
                      className="w-[88px] h-8 px-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-[11px] font-['JetBrains_Mono',monospace] tabular-nums font-semibold text-slate-900 dark:text-slate-100 outline-none focus:bg-white dark:focus:bg-slate-800 focus:border-blue-500 transition shrink-0"
                    />
                  </label>
                </div>
                <p className="text-[10.5px] leading-snug text-slate-500 dark:text-slate-400">
                  Use <strong>Nº</strong> (ex: <strong>1 - MARCOS</strong>) para ordenar a pré-fila (máx. 2 exibidos) e defina os horários de <strong>entrada</strong> e <strong>saída fixa</strong> — fora do expediente, o separador não entra na fila.
                </p>
              </form>

              {separatorModalError && (
                <div className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
                  {separatorModalError}
                </div>
              )}

              <div className="space-y-2">
                <div className="text-[11px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Nomes cadastrados ({savedSeparators.length})
                </div>

                {savedSeparators.length === 0 ? (
                  <div className="py-8 px-4 rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-center space-y-1">
                    <p className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                      Nenhum separador cadastrado ainda
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Digite um nome acima e clique em Salvar para aparecer nas opções.
                    </p>
                  </div>
                ) : (
                  <ul className="divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
                    {savedSeparators.map(name => {
                      const sepColor = getSeparatorColor(name);
                      const parsed = parseSeparatorQueueEntry(name);
                      const shiftKey = parsed.displayName || name;
                      const isBlockedThis = isSeparatorBlocked(name, blockedSeparators);
                      const isSavingThisBlock = savingBlockedKey === shiftKey;
                      const shiftInfo = getSeparatorShiftStatus(name, {
                        entries: separatorEntries,
                        departures: separatorDepartures,
                        nowMinutes: nowSaoPauloMinutes
                      });
                      const isEditingSep = editingSeparatorOrig === name;
                      return (
                      <li
                        key={name}
                        className="px-3 py-2.5 flex items-center justify-between gap-2 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800/60 transition"
                      >
                        {isEditingSep ? (
                          <form onSubmit={handleSaveEditSeparator} className="space-y-1.5 w-full">
                            <div className="flex items-center gap-1.5 w-full">
                              <input
                                type="number"
                                min={1}
                                max={999}
                                inputMode="numeric"
                                value={editingSeparatorNum}
                                onChange={e => setEditingSeparatorNum(e.target.value)}
                                placeholder="Nº"
                                aria-label="Editar número do separador"
                                className="w-12 h-8 px-1 text-center rounded-lg border border-blue-400 bg-white dark:bg-slate-800 text-xs font-['JetBrains_Mono',monospace] font-bold text-slate-900 dark:text-slate-100 outline-none shrink-0"
                              />
                              <input
                                type="text"
                                autoFocus
                                value={editingSeparatorName}
                                onChange={e => setEditingSeparatorName(e.target.value.toUpperCase())}
                                maxLength={80}
                                aria-label="Editar nome do separador"
                                className="flex-1 min-w-[100px] h-8 px-2 rounded-lg border border-blue-400 bg-white dark:bg-slate-800 text-xs font-semibold uppercase text-slate-900 dark:text-slate-100 outline-none"
                              />
                              <button
                                type="submit"
                                disabled={separatorBusy}
                                className="h-8 px-2.5 rounded-lg bg-emerald-600 hover:bg-emerald-700 disabled:opacity-50 text-white text-[11px] font-bold cursor-pointer shrink-0"
                              >
                                OK
                              </button>
                              <button
                                type="button"
                                onClick={handleCancelEditSeparator}
                                className="h-8 w-8 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 inline-flex items-center justify-center cursor-pointer shrink-0"
                                aria-label="Cancelar edição"
                              >
                                <X className="w-3.5 h-3.5" />
                              </button>
                            </div>
                            <div className="flex flex-wrap items-center gap-2 pl-[54px]">
                              <label className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                                <span>Ent.</span>
                                <input
                                  type="time"
                                  value={editingSeparatorEntry}
                                  onChange={e => setEditingSeparatorEntry(e.target.value)}
                                  title="Horário de entrada (opcional)"
                                  aria-label="Editar horário de entrada"
                                  className="w-[82px] h-7 px-1.5 rounded-lg border border-blue-400 bg-white dark:bg-slate-800 text-[11px] font-['JetBrains_Mono',monospace] tabular-nums font-semibold text-slate-900 dark:text-slate-100 outline-none shrink-0"
                                />
                              </label>
                              <label className="inline-flex items-center gap-1 text-[10px] font-semibold text-slate-600 dark:text-slate-300">
                                <span>Saí.</span>
                                <input
                                  type="time"
                                  value={editingSeparatorDeparture}
                                  onChange={e => setEditingSeparatorDeparture(e.target.value)}
                                  title="Horário de saída fixo (opcional)"
                                  aria-label="Editar horário de saída fixo"
                                  className="w-[82px] h-7 px-1.5 rounded-lg border border-blue-400 bg-white dark:bg-slate-800 text-[11px] font-['JetBrains_Mono',monospace] tabular-nums font-semibold text-slate-900 dark:text-slate-100 outline-none shrink-0"
                                />
                              </label>
                            </div>
                          </form>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => {
                                if (targetRowForModal !== null) {
                                  handleSelectSavedSeparator(targetRowForModal, name);
                                  setShowSeparatorsModal(false);
                                  setTargetRowForModal(null);
                                }
                              }}
                              className={`flex-1 min-w-0 text-left text-xs font-bold uppercase inline-flex items-center gap-1.5 flex-wrap ${
                                targetRowForModal !== null
                                  ? 'hover:opacity-80 cursor-pointer'
                                  : 'cursor-default'
                              }`}
                              title={
                                targetRowForModal !== null
                                  ? `Usar ${name} no Pedido Nº ${orderData.rows[targetRowForModal]?.pedido}`
                                  : name
                              }
                            >
                              <span
                                className={`w-2.5 h-2.5 rounded-full shrink-0 ${
                                  isBlockedThis ? 'bg-rose-500' : sepColor?.dot || 'bg-slate-400'
                                }`}
                                aria-hidden="true"
                              />
                              <span
                                className={`truncate ${
                                  isBlockedThis
                                    ? 'text-slate-400 dark:text-slate-500 line-through'
                                    : sepColor?.text || 'text-slate-800 dark:text-slate-200'
                                }`}
                              >
                                {name}
                              </span>
                              {isBlockedThis && (
                                <span className="inline-flex items-center gap-0.5 text-[9px] font-bold px-1.5 py-0.5 rounded bg-rose-50 dark:bg-rose-950/60 text-rose-700 dark:text-rose-300 border border-rose-200 dark:border-rose-800 shrink-0 normal-case">
                                  <Lock className="w-2.5 h-2.5" />
                                  Bloqueado
                                </span>
                              )}
                              {parsed.orderNumber !== null && !isBlockedThis && (
                                <span className="text-[9px] font-['JetBrains_Mono',monospace] px-1 py-0.5 rounded bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300 border border-blue-200/80 dark:border-blue-800 shrink-0">
                                  Fila
                                </span>
                              )}
                              {(shiftInfo.entryTime || shiftInfo.departureTime) && (
                                <span
                                  className={`inline-flex items-center gap-0.5 text-[9px] font-['JetBrains_Mono',monospace] px-1.5 py-0.5 rounded border shrink-0 normal-case ${
                                    shiftInfo.beforeEntry
                                      ? 'bg-sky-50 dark:bg-sky-950/50 text-sky-700 dark:text-sky-300 border-sky-200 dark:border-sky-800'
                                      : shiftInfo.pastDeparture
                                      ? 'bg-slate-100 dark:bg-slate-800 text-slate-500 dark:text-slate-400 border-slate-300 dark:border-slate-700'
                                      : 'bg-amber-50 dark:bg-amber-950/40 text-amber-700 dark:text-amber-300 border-amber-200 dark:border-amber-800'
                                  }`}
                                >
                                  <Clock className="w-2.5 h-2.5 shrink-0" />
                                  {shiftInfo.beforeEntry && shiftInfo.entryTime
                                    ? `Entra ${shiftInfo.entryTime}`
                                    : shiftInfo.pastDeparture && shiftInfo.departureTime
                                    ? `Saiu ${shiftInfo.departureTime}`
                                    : shiftInfo.entryTime && shiftInfo.departureTime
                                    ? `${shiftInfo.entryTime}–${shiftInfo.departureTime}`
                                    : shiftInfo.entryTime
                                    ? `Ent. ${shiftInfo.entryTime}`
                                    : `Saí. ${shiftInfo.departureTime}`}
                                </span>
                              )}
                            </button>

                            <div className="flex items-center gap-1 shrink-0">
                              {targetRowForModal !== null && (
                                <button
                                  type="button"
                                  onClick={() => {
                                    handleSelectSavedSeparator(targetRowForModal, name);
                                    setShowSeparatorsModal(false);
                                    setTargetRowForModal(null);
                                  }}
                                  className="h-7 px-2.5 rounded-lg bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 text-[11px] font-bold cursor-pointer"
                                >
                                  Usar
                                </button>
                              )}
                              <button
                                type="button"
                                onClick={() => void handleToggleBlockSeparator(name)}
                                disabled={
                                  isSavingThisBlock ||
                                  savingBlockedKey !== null ||
                                  separatorBusy ||
                                  removingSeparator === name
                                }
                                title={
                                  isBlockedThis
                                    ? `Desbloquear ${parsed.displayName} (voltar para a fila)`
                                    : `Bloquear ${parsed.displayName} (deixar fora da fila)`
                                }
                                aria-label={
                                  isBlockedThis
                                    ? `Desbloquear ${parsed.displayName}`
                                    : `Bloquear ${parsed.displayName}`
                                }
                                aria-pressed={isBlockedThis}
                                className={`h-7 w-7 rounded-lg inline-flex items-center justify-center transition cursor-pointer disabled:opacity-50 ${
                                  isBlockedThis
                                    ? 'text-rose-600 dark:text-rose-300 bg-rose-50 dark:bg-rose-950/60 hover:bg-rose-100 dark:hover:bg-rose-900/70'
                                    : 'text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50'
                                }`}
                              >
                                {isSavingThisBlock ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : isBlockedThis ? (
                                  <Lock className="w-3.5 h-3.5" />
                                ) : (
                                  <Unlock className="w-3.5 h-3.5" />
                                )}
                              </button>
                              <button
                                type="button"
                                onClick={() => handleStartEditSeparator(name)}
                                disabled={separatorBusy || removingSeparator === name}
                                title={`Numerar ou editar ${name}`}
                                aria-label={`Editar separador ${name}`}
                                className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-slate-400 hover:text-blue-600 dark:hover:text-blue-400 hover:bg-blue-50 dark:hover:bg-blue-950/50 transition cursor-pointer disabled:opacity-50"
                              >
                                <Pencil className="w-3.5 h-3.5" />
                              </button>
                              <button
                                type="button"
                                onClick={() => handleDeleteSeparator(name)}
                                disabled={removingSeparator === name}
                                title={`Remover ${name}`}
                                aria-label={`Remover separador ${name}`}
                                className="h-7 w-7 rounded-lg inline-flex items-center justify-center text-slate-400 hover:text-rose-600 dark:hover:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/50 transition cursor-pointer disabled:opacity-50"
                              >
                                {removingSeparator === name ? (
                                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                                ) : (
                                  <Trash2 className="w-3.5 h-3.5" />
                                )}
                              </button>
                            </div>
                          </>
                        )}
                      </li>
                      );
                    })}
                  </ul>
                )}
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Item Shortage Observation Modal (Public: write & confirm; ADM: view & optionally clear) */}
      {shortageModalRow && (
        <div
          className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4"
          onMouseDown={e => {
            if (e.target === e.currentTarget) handleCloseShortageModal();
          }}
        >
          <div
            role="dialog"
            aria-modal="true"
            aria-labelledby="shortage-note-modal-title"
            className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden"
          >
            <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
              <div className="flex items-center gap-2.5 min-w-0">
                <div className="w-8 h-8 rounded-lg bg-amber-50 dark:bg-amber-950/60 border border-amber-200 dark:border-amber-800 text-amber-600 dark:text-amber-400 flex items-center justify-center shrink-0">
                  <MessageSquareWarning className="w-4 h-4" />
                </div>
                <div className="min-w-0">
                  <h3
                    id="shortage-note-modal-title"
                    className="text-sm font-bold text-slate-900 dark:text-white leading-tight truncate"
                  >
                    {isAdmin ? 'Observação dos Separadores' : 'Observação de Falta de Itens'}
                  </h3>
                  <p className="text-[11px] text-slate-500 dark:text-slate-400 truncate uppercase font-['JetBrains_Mono',monospace]">
                    #{shortageModalRow.pedido} · {shortageModalRow.cliente}
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={handleCloseShortageModal}
                disabled={shortageNoteSaving || shortageNoteDeleting}
                aria-label="Fechar janela"
                className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {isAdmin ? (
              <div className="p-5 space-y-4">
                {activeShortageNote ? (
                  <div className="space-y-2.5">
                    <div className="p-3.5 rounded-xl bg-amber-50/85 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800/80 text-xs sm:text-sm text-slate-900 dark:text-slate-100 whitespace-pre-wrap break-words leading-relaxed">
                      {activeShortageNote.note}
                    </div>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 font-['JetBrains_Mono',monospace]">
                      Atualizada às{' '}
                      {new Date(activeShortageNote.updatedAt).toLocaleTimeString('pt-BR', {
                        hour: '2-digit',
                        minute: '2-digit'
                      })}
                    </p>
                  </div>
                ) : (
                  <div className="py-8 px-4 rounded-xl border border-dashed border-slate-200 dark:border-slate-800 text-center space-y-1">
                    <p className="text-xs font-semibold text-slate-700 dark:text-slate-200">
                      Nenhuma observação registrada
                    </p>
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Os separadores ainda não enviaram observação de falta de itens para este pedido.
                    </p>
                  </div>
                )}

                {shortageNoteError && (
                  <div className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
                    {shortageNoteError}
                  </div>
                )}

                <div className="flex items-center justify-between gap-2 pt-1">
                  <div className="flex items-center gap-2">
                    {activeShortageNote &&
                      (confirmDeleteNote ? (
                        <>
                          <button
                            type="button"
                            disabled={shortageNoteDeleting}
                            onClick={() => void handleDeleteShortageNote()}
                            className="h-9 px-3 rounded-xl bg-rose-600 hover:bg-rose-700 disabled:opacity-60 text-white text-xs font-bold inline-flex items-center gap-1.5 cursor-pointer transition"
                          >
                            {shortageNoteDeleting && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                            <span>Confirmar</span>
                          </button>
                          <button
                            type="button"
                            disabled={shortageNoteDeleting}
                            onClick={() => setConfirmDeleteNote(false)}
                            className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 text-xs font-semibold text-slate-600 dark:text-slate-300 cursor-pointer"
                          >
                            Cancelar
                          </button>
                        </>
                      ) : (
                        <button
                          type="button"
                          onClick={() => setConfirmDeleteNote(true)}
                          className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:border-rose-200 dark:hover:border-rose-800 text-slate-600 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 text-xs font-semibold inline-flex items-center gap-1.5 cursor-pointer transition"
                        >
                          <Trash2 className="w-3.5 h-3.5" />
                          <span>Remover</span>
                        </button>
                      ))}
                  </div>
                  <button
                    type="button"
                    onClick={handleCloseShortageModal}
                    className="h-9 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold cursor-pointer transition"
                  >
                    Fechar
                  </button>
                </div>
              </div>
            ) : (
              <form onSubmit={handleSubmitShortageNote} className="p-5 space-y-3.5">
                {activeShortageNote && (
                  <div className="px-3 py-2 rounded-xl bg-amber-50 dark:bg-amber-950/40 border border-amber-200 dark:border-amber-800/80 text-[11px] font-medium text-amber-900 dark:text-amber-200">
                    Observação já registrada às{' '}
                    {new Date(activeShortageNote.updatedAt).toLocaleTimeString('pt-BR', {
                      hour: '2-digit',
                      minute: '2-digit'
                    })}{' '}
                    — você pode atualizar o texto e confirmar.
                  </div>
                )}

                <div className="space-y-1.5">
                  <label
                    htmlFor="shortage-note-textarea"
                    className="block text-xs font-bold text-slate-700 dark:text-slate-200"
                  >
                    Descreva os itens em falta
                  </label>
                  <textarea
                    id="shortage-note-textarea"
                    autoFocus
                    rows={4}
                    maxLength={ORDER_SHORTAGE_NOTE_MAX_LENGTH}
                    value={shortageNoteDraft}
                    onChange={e => {
                      setShortageNoteDraft(e.target.value.slice(0, ORDER_SHORTAGE_NOTE_MAX_LENGTH));
                      if (shortageNoteError) setShortageNoteError(null);
                    }}
                    placeholder="Ex: Faltou 2 caixas de leite e 1 fardo de açúcar..."
                    className="w-full p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-xs sm:text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 outline-none focus:bg-white dark:focus:bg-slate-800 focus:border-blue-500 transition resize-none"
                  />
                  <div className="flex items-center justify-between text-[11px]">
                    <span className="text-slate-500 dark:text-slate-400">
                      Limite máximo de {ORDER_SHORTAGE_NOTE_MAX_LENGTH} caracteres
                    </span>
                    <span
                      className={`font-['JetBrains_Mono',monospace] tabular-nums font-bold ${
                        shortageNoteDraft.length >= ORDER_SHORTAGE_NOTE_MAX_LENGTH
                          ? 'text-rose-600 dark:text-rose-400'
                          : shortageNoteDraft.length >= 180
                          ? 'text-amber-600 dark:text-amber-400'
                          : 'text-slate-500 dark:text-slate-400'
                      }`}
                    >
                      {shortageNoteDraft.length}/{ORDER_SHORTAGE_NOTE_MAX_LENGTH}
                    </span>
                  </div>
                </div>

                {shortageNoteError && (
                  <div className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
                    {shortageNoteError}
                  </div>
                )}

                <div className="flex items-center justify-end gap-2 pt-1">
                  <button
                    type="button"
                    disabled={shortageNoteSaving}
                    onClick={handleCloseShortageModal}
                    className="h-9 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer disabled:opacity-50"
                  >
                    Cancelar
                  </button>
                  <button
                    type="submit"
                    disabled={shortageNoteSaving || !shortageNoteDraft.trim()}
                    className="h-9 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm shadow-blue-500/20 cursor-pointer transition"
                  >
                    {shortageNoteSaving ? (
                      <Loader2 className="w-3.5 h-3.5 animate-spin" />
                    ) : (
                      <Check className="w-3.5 h-3.5 stroke-[2.5]" />
                    )}
                    <span>{shortageNoteSaving ? 'Enviando...' : 'Confirmar envio'}</span>
                  </button>
                </div>
              </form>
            )}
          </div>
        </div>
      )}

      {/* Confirmation Card Modal: Toggle Sheet Status (Em aberto / Concluída) */}
      {statusConfirm && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center p-4 bg-slate-900/55 backdrop-blur-xs"
          onClick={handleCloseStatusConfirm}
          role="dialog"
          aria-modal="true"
          aria-labelledby="status-confirm-modal-title"
        >
          <div
            className="w-full max-w-md rounded-2xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-2xl overflow-hidden"
            onClick={e => e.stopPropagation()}
          >
            <div
              className={`px-5 py-4 border-b flex items-center justify-between gap-3 ${
                statusConfirm.nextStatus === 'aberto'
                  ? 'border-amber-200/80 dark:border-amber-900/60 bg-amber-50/70 dark:bg-amber-950/30'
                  : 'border-emerald-200/80 dark:border-emerald-900/60 bg-emerald-50/70 dark:bg-emerald-950/30'
              }`}
            >
              <div className="flex items-center gap-2.5 min-w-0">
                <div
                  className={`w-9 h-9 rounded-xl flex items-center justify-center shrink-0 ${
                    statusConfirm.nextStatus === 'aberto'
                      ? 'bg-amber-100 dark:bg-amber-900/60 text-amber-700 dark:text-amber-300'
                      : 'bg-emerald-100 dark:bg-emerald-900/60 text-emerald-700 dark:text-emerald-300'
                  }`}
                >
                  {statusConfirm.nextStatus === 'aberto' ? (
                    <Clock className="w-4.5 h-4.5" />
                  ) : (
                    <CheckCircle2 className="w-4.5 h-4.5" />
                  )}
                </div>
                <div className="min-w-0">
                  <h3
                    id="status-confirm-modal-title"
                    className="text-sm font-extrabold text-slate-900 dark:text-white leading-tight"
                  >
                    {statusConfirm.nextStatus === 'aberto'
                      ? 'Marcar planilha como Em aberto?'
                      : 'Marcar planilha como Concluída?'}
                  </h3>
                  <p className="text-[11px] font-medium text-slate-600 dark:text-slate-400 mt-0.5 truncate">
                    {statusConfirm.kind === 'current'
                      ? `Planilha de hoje · ${statusConfirm.dateLabel}`
                      : `Planilha arquivada · ${statusConfirm.item.dateLabel}`}
                  </p>
                </div>
              </div>
              <button
                type="button"
                disabled={isStatusConfirmBusy}
                onClick={handleCloseStatusConfirm}
                aria-label="Fechar confirmação"
                className="w-8 h-8 rounded-lg inline-flex items-center justify-center text-slate-500 hover:text-slate-800 dark:hover:text-slate-200 hover:bg-white/70 dark:hover:bg-slate-800/70 transition cursor-pointer disabled:opacity-50"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            <div className="p-5 space-y-4">
              <p className="text-xs sm:text-[13px] leading-relaxed text-slate-700 dark:text-slate-300">
                {statusConfirm.kind === 'current'
                  ? statusConfirm.nextStatus === 'aberto'
                    ? 'A planilha de hoje ficará marcada como Em aberto e continuará disponível para os separadores mesmo após 00h.'
                    : 'A planilha de hoje voltará ao status Concluída, seguindo o encerramento normal do dia.'
                  : statusConfirm.nextStatus === 'aberto'
                  ? `A planilha de ${statusConfirm.item.dateLabel} ficará visível para os separadores continuarem a separação. Enquanto estiver Em aberto, a lista de hoje ficará oculta ao público.`
                  : `A planilha de ${statusConfirm.item.dateLabel} será encerrada como Concluída e a lista de hoje ficará liberada para visualização pública.`}
              </p>

              <div className="flex items-center justify-end gap-2 pt-1">
                <button
                  type="button"
                  disabled={isStatusConfirmBusy}
                  onClick={handleCloseStatusConfirm}
                  className="h-9 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-semibold text-slate-700 dark:text-slate-200 cursor-pointer disabled:opacity-50"
                >
                  Cancelar
                </button>
                <button
                  type="button"
                  disabled={isStatusConfirmBusy}
                  onClick={() => void handleConfirmStatusChange()}
                  className={`h-9 px-4 rounded-xl text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm cursor-pointer transition disabled:opacity-60 ${
                    statusConfirm.nextStatus === 'aberto'
                      ? 'bg-amber-600 hover:bg-amber-700 shadow-amber-500/20'
                      : 'bg-emerald-600 hover:bg-emerald-700 shadow-emerald-500/20'
                  }`}
                >
                  {isStatusConfirmBusy ? (
                    <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  ) : statusConfirm.nextStatus === 'aberto' ? (
                    <Clock className="w-3.5 h-3.5" />
                  ) : (
                    <CheckCircle2 className="w-3.5 h-3.5" />
                  )}
                  <span>
                    {isStatusConfirmBusy
                      ? 'Atualizando...'
                      : statusConfirm.nextStatus === 'aberto'
                      ? 'Confirmar: Em aberto'
                      : 'Confirmar: Concluída'}
                  </span>
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
};

function escapeHtml(text: string): string {
  return String(text ?? '').replace(/[&<>"']/g, ch => {
    switch (ch) {
      case '&':
        return '&amp;';
      case '<':
        return '&lt;';
      case '>':
        return '&gt;';
      case '"':
        return '&quot;';
      case "'":
        return '&#039;';
      default:
        return ch;
    }
  });
}

const MAX_CLIENTE_DISPLAY_LENGTH = 25;
const MAX_CLIENTE_DISPLAY_LENGTH_ADMIN = 40;

function stripTrailingDuplicateTag(value: string): string {
  return value.replace(/\s*\(\d+\)\s*$/, '').trimEnd();
}

function extractClientBaseName(raw: string): string {
  const cleaned = stripTrailingDuplicateTag(String(raw ?? '').replace(/\s+/g, ' ').trim()).toUpperCase();
  if (!cleaned) return '';
  const withoutCode = cleaned.match(/^\d+\s*[-–—]\s*(.+)$/);
  return (withoutCode ? withoutCode[1] : cleaned).trim();
}

function computeDuplicateClientSequences(rows: DailyOrderRow[]): number[] {
  const counts = new Map<string, number>();
  const baseNames = rows.map(row => {
    const base = extractClientBaseName(row.cliente);
    if (base) {
      counts.set(base, (counts.get(base) || 0) + 1);
    }
    return base;
  });

  const seen = new Map<string, number>();
  return baseNames.map(base => {
    if (!base || (counts.get(base) || 0) < 2) return 0;
    const next = (seen.get(base) || 0) + 1;
    seen.set(base, next);
    return next;
  });
}

function formatClienteDisplay(
  text: string,
  maxLength = MAX_CLIENTE_DISPLAY_LENGTH,
  duplicateSeq = 0
): string {
  const value = String(text ?? '');
  if (duplicateSeq > 0) {
    const base = stripTrailingDuplicateTag(value);
    const suffix = ` (${duplicateSeq})`;
    const available = Math.max(1, maxLength - suffix.length);
    const trimmed =
      base.length > available
        ? base.slice(0, available).replace(/[\s\-–—,./]+$/g, '')
        : base.trimEnd();
    return `${trimmed}${suffix}`;
  }
  if (value.length <= maxLength) return value;
  return `${value.slice(0, maxLength).trimEnd()}...`;
}

function splitClienteCodeAndName(raw: string): {
  code: string;
  separator: string;
  name: string;
  hasCode: boolean;
} {
  const value = String(raw ?? '');
  const match = value.match(/^(\s*[A-Za-z0-9./]+)(\s*[-–—]\s*)(.*)$/);
  if (match) {
    return {
      code: match[1].trim(),
      separator: match[2],
      name: match[3],
      hasCode: true
    };
  }
  return {
    code: '',
    separator: '',
    name: value,
    hasCode: false
  };
}

function computeOrderRowsStats(rows: DailyOrderRow[]) {
  const map = new Map<string, { count: number; priorityCount: number }>();
  let separatedCount = 0;
  let withoutSepCount = 0;
  let priorityTotal = 0;

  for (const row of rows) {
    const hasCliente = row.cliente.trim() !== '';
    const sepName = normalizeSeparatorName(row.separador);
    const isPrio = Boolean(row.prioridade);

    if (sepName) {
      separatedCount += 1;
      if (isPrio) priorityTotal += 1;
      const curr = map.get(sepName) || { count: 0, priorityCount: 0 };
      curr.count += 1;
      if (isPrio) curr.priorityCount += 1;
      map.set(sepName, curr);
    } else if (hasCliente) {
      withoutSepCount += 1;
      if (isPrio) priorityTotal += 1;
    }
  }

  const totalTracked = separatedCount + withoutSepCount;
  const bySeparator = Array.from(map.entries())
    .map(([name, info]) => ({
      name,
      count: info.count,
      priorityCount: info.priorityCount,
      pctOfSeparated: separatedCount > 0 ? (info.count / separatedCount) * 100 : 0,
      pctOfTotal: totalTracked > 0 ? (info.count / totalTracked) * 100 : 0
    }))
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'pt-BR'));

  return {
    separatedCount,
    withoutSepCount,
    totalTracked,
    priorityTotal,
    separatedPctNum: totalTracked > 0 ? (separatedCount / totalTracked) * 100 : 0,
    withoutSepPctNum: totalTracked > 0 ? (withoutSepCount / totalTracked) * 100 : 0,
    separatedPct: formatPct(separatedCount, totalTracked),
    withoutSepPct: formatPct(withoutSepCount, totalTracked),
    bySeparator
  };
}

function formatPct(count: number, total: number): string {
  if (total <= 0) return '0%';
  const pct = (count / total) * 100;
  return `${pct % 1 === 0 ? pct.toFixed(0) : pct.toFixed(1).replace('.', ',')}%`;
}
