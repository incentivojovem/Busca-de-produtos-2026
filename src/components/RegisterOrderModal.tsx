import React, { useState, useEffect, useMemo, useRef } from 'react';
import {
  ClipboardList,
  X,
  CheckCircle2,
  AlertCircle,
  Loader2,
  ChevronDown,
  Check,
  AlertTriangle,
  Keyboard
} from 'lucide-react';
import { DailyOrderControlData } from '../types';
import {
  fetchCurrentOrderControl,
  fetchSavedSeparators,
  fetchSavedSeparatorEntries,
  fetchSavedSeparatorDepartures,
  fetchSavedBlockedSeparators,
  registerClientInOrderControl,
  normalizeSeparatorName,
  computePreSeparatorQueue,
  getSaoPauloCurrentMinutes
} from '../utils/orderControlService';

export interface RegisterClientTarget {
  code: string;
  name: string;
}

interface RegisterOrderModalProps {
  target: RegisterClientTarget | null;
  onClose: () => void;
  onSuccess: (assignedPedido: number, clienteText: string, savedData?: DailyOrderControlData) => void;
  title?: string;
  confirmLabel?: string;
  submittingLabel?: string;
}

export const RegisterOrderModal: React.FC<RegisterOrderModalProps> = ({
  target,
  onClose,
  onSuccess,
  title = 'Registrar no Controle de Pedidos',
  confirmLabel = 'Confirmar Registro',
  submittingLabel = 'Registrando...'
}) => {
  const [loadingList, setLoadingList] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [currentData, setCurrentData] = useState<DailyOrderControlData | null>(null);
  const [pendingRequests, setPendingRequests] = useState<Array<{
    id: string;
    dateKey: string;
    pedido: number;
    cliente: string;
    separador: string;
    status: 'pendente' | 'aceito' | 'recusado' | 'cancelado';
    requestedAt: string;
    updatedAt: string;
  }>>([]);
  const [savedSeparators, setSavedSeparators] = useState<string[]>([]);
  const [separatorEntries, setSeparatorEntries] = useState<Record<string, string>>({});
  const [separatorDepartures, setSeparatorDepartures] = useState<Record<string, string>>({});
  const [blockedSeparators, setBlockedSeparators] = useState<string[]>([]);
  const [showSepDropdown, setShowSepDropdown] = useState(false);
  const [sepFilterActive, setSepFilterActive] = useState(false);
  const [separador, setSeparador] = useState('');
  const [prioridade, setPrioridade] = useState(false);
  const [digitando, setDigitando] = useState(false);
  const [obs, setObs] = useState('');
  const [error, setError] = useState<string | null>(null);
  const sepWrapRef = useRef<HTMLDivElement | null>(null);
  const priorityObsRef = useRef<HTMLInputElement | null>(null);
  const userClearedSepRef = useRef(false);

  useEffect(() => {
    if (!target) return;
    let active = true;
    userClearedSepRef.current = false;
    setSeparador('');
    setPrioridade(false);
    setDigitando(false);
    setObs('');
    setShowSepDropdown(false);
    setSepFilterActive(false);
    setError(null);
    setLoadingList(true);

    fetchCurrentOrderControl({ isAdmin: true })
      .then(res => {
        if (!active) return;
        setCurrentData(res.data);
        const reqList = Array.isArray(res.requests) ? res.requests : [];
        setPendingRequests(reqList);
        const loadedEntries =
          res.separatorEntries && typeof res.separatorEntries === 'object'
            ? res.separatorEntries
            : {};
        setSeparatorEntries(loadedEntries);
        const loadedDeps =
          res.separatorDepartures && typeof res.separatorDepartures === 'object'
            ? res.separatorDepartures
            : {};
        setSeparatorDepartures(loadedDeps);
        const loadedBlocked = Array.isArray(res.blockedSeparators)
          ? res.blockedSeparators
          : [];
        setBlockedSeparators(loadedBlocked);
        const nowMins = getSaoPauloCurrentMinutes();
        const applyLoadedSeparators = (
          list: string[],
          deps: Record<string, string> = loadedDeps,
          entries: Record<string, string> = loadedEntries,
          blocked: string[] = loadedBlocked
        ) => {
          setSavedSeparators(list);
          const qData = computePreSeparatorQueue(res.data.rows, list, reqList, {
            separatorEntries: entries,
            separatorDepartures: deps,
            blockedSeparators: blocked,
            nowMinutes: nowMins
          });
          if (qData.queue.length > 0) {
            setSeparador(prev => (prev.trim() ? prev : qData.queue[0]));
          }
        };
        if (Array.isArray(res.separators) && res.separators.length > 0) {
          applyLoadedSeparators(res.separators, loadedDeps, loadedEntries, loadedBlocked);
        } else {
          Promise.all([
            fetchSavedSeparators().catch(() => []),
            fetchSavedSeparatorDepartures().catch(() => loadedDeps),
            fetchSavedSeparatorEntries().catch(() => loadedEntries),
            fetchSavedBlockedSeparators().catch(() => loadedBlocked)
          ]).then(([list, deps, entries, blocked]) => {
            if (active) {
              setSeparatorDepartures(deps);
              setSeparatorEntries(entries);
              setBlockedSeparators(blocked);
              applyLoadedSeparators(list, deps, entries, blocked);
            }
          });
        }
      })
      .catch(err => {
        if (!active) return;
        setError(err?.message || 'Não foi possível verificar a lista atual.');
      })
      .finally(() => {
        if (active) setLoadingList(false);
      });

    return () => {
      active = false;
    };
  }, [target]);

  useEffect(() => {
    if (!showSepDropdown) return;
    const onOutside = (e: MouseEvent) => {
      if (sepWrapRef.current && !sepWrapRef.current.contains(e.target as Node)) {
        setShowSepDropdown(false);
      }
    };
    document.addEventListener('mousedown', onOutside);
    return () => document.removeEventListener('mousedown', onOutside);
  }, [showSepDropdown]);

  const formattedEntry = useMemo(() => {
    if (!target) return '';
    const c = target.code.trim().toUpperCase();
    const n = target.name.trim().toUpperCase();
    return c ? `${c} - ${n}` : n;
  }, [target]);

  const nextAvailableSlot = useMemo(() => {
    if (!currentData) return null;
    const idx = currentData.rows.findIndex(
      r =>
        r.cliente.trim() === '' &&
        r.separador.trim() === '' &&
        String(r.obs ?? '').trim() === ''
    );
    return idx >= 0 ? idx + 1 : -1;
  }, [currentData]);

  const existingMatches = useMemo(() => {
    if (!currentData || !target) return [];
    const codeUpper = target.code.trim().toUpperCase();
    const nameUpper = target.name.trim().toUpperCase();
    return currentData.rows.filter(r => {
      const cli = r.cliente.trim().toUpperCase();
      if (!cli) return false;
      if (codeUpper && cli.includes(codeUpper)) return true;
      if (nameUpper && cli.includes(nameUpper)) return true;
      return false;
    });
  }, [currentData, target]);

  const separatorOptions = useMemo(() => {
    const cleanTyped = normalizeSeparatorName(separador);
    if (!sepFilterActive || !cleanTyped) return savedSeparators;
    return savedSeparators.filter(s => s.includes(cleanTyped));
  }, [savedSeparators, separador, sepFilterActive]);

  const preSeparatorQueue = useMemo(() => {
    if (!currentData) {
      return {
        numberedSeparators: [],
        activeSeparators: [],
        notStartedSeparators: [],
        departedSeparators: [],
        blockedSeparators: [],
        queue: [],
        busySeparators: []
      };
    }
    return computePreSeparatorQueue(currentData.rows, savedSeparators, pendingRequests, {
      separatorEntries,
      separatorDepartures,
      blockedSeparators,
      nowMinutes: getSaoPauloCurrentMinutes()
    });
  }, [currentData, savedSeparators, pendingRequests, separatorEntries, separatorDepartures, blockedSeparators]);

  if (!target) return null;

  const isFull = nextAvailableSlot === -1;

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || isFull) return;

    const effectiveSep = digitando
      ? ''
      : separador.trim() || (!userClearedSepRef.current ? preSeparatorQueue.queue[0] || '' : '');

    setSubmitting(true);
    setError(null);
    try {
      const res = await registerClientInOrderControl({
        code: target.code,
        name: target.name,
        separador: effectiveSep,
        prioridade,
        digitando,
        obs: prioridade ? obs.trim() : ''
      });
      onSuccess(res.assignedPedido, res.clienteText, res.data);
    } catch (err: any) {
      setError(err?.message || 'Não foi possível registrar na lista.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-[60] bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4"
      onMouseDown={e => {
        if (e.target === e.currentTarget && !submitting) onClose();
      }}
    >
      <div className="w-full max-w-md bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl shadow-2xl overflow-hidden">
        <div className="px-5 py-4 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-emerald-50 dark:bg-emerald-950/60 border border-emerald-200 dark:border-emerald-800 text-emerald-700 dark:text-emerald-300 flex items-center justify-center shrink-0">
              <ClipboardList className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-bold text-slate-900 dark:text-white leading-tight truncate">
                {title}
              </h3>
              <p className="text-[11px] text-slate-500 dark:text-slate-400">
                {currentData?.dateLabel ? `Planilha de ${currentData.dateLabel}` : 'Planilha de hoje'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={onClose}
            disabled={submitting}
            aria-label="Fechar confirmação"
            className="p-1.5 rounded-lg text-slate-500 hover:bg-slate-100 dark:hover:bg-slate-800 cursor-pointer"
          >
            <X className="w-4 h-4" />
          </button>
        </div>

        <form onSubmit={handleConfirm} className="p-5 space-y-4">
          {/* Client + Code Preview */}
          <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/70 border border-slate-200 dark:border-slate-700/80 space-y-1.5">
            <div className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Será registrado como
            </div>
            <div
              className={`text-sm font-extrabold break-words transition-all ${
                digitando
                  ? 'text-orange-600 dark:text-orange-400 opacity-70'
                  : 'text-slate-900 dark:text-white'
              }`}
            >
              {formattedEntry}
            </div>
            <div className="pt-1 flex items-center gap-2 text-xs font-['JetBrains_Mono',monospace] tabular-nums">
              {loadingList ? (
                <span className="inline-flex items-center gap-1.5 text-slate-500 dark:text-slate-400 font-sans">
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  Verificando próxima linha disponível...
                </span>
              ) : isFull ? (
                <span className="inline-flex items-center gap-1.5 text-rose-600 dark:text-rose-400 font-sans font-semibold">
                  <AlertCircle className="w-3.5 h-3.5 shrink-0" />
                  Todas as 60 linhas já estão preenchidas hoje.
                </span>
              ) : nextAvailableSlot ? (
                <span className="inline-flex items-center gap-1.5 text-emerald-700 dark:text-emerald-300 font-semibold">
                  <CheckCircle2 className="w-3.5 h-3.5 shrink-0" />
                  <span>Próxima posição disponível: Pedido Nº {nextAvailableSlot}</span>
                </span>
              ) : null}
            </div>
          </div>

          {existingMatches.length > 0 && (
            <div className="px-3 py-2.5 rounded-xl bg-amber-50 dark:bg-amber-950/35 border border-amber-200 dark:border-amber-800 text-xs text-amber-800 dark:text-amber-200">
              Este cliente já aparece hoje no(s) Pedido(s) Nº{' '}
              <strong>{existingMatches.map(m => m.pedido).join(', ')}</strong>. Confirme se deseja registrar novamente.
            </div>
          )}

          {/* Optional Separator input with saved options dropdown */}
          <div className="space-y-1.5" ref={sepWrapRef}>
            <div className="flex items-center justify-between gap-2">
              <label
                htmlFor="registerSeparadorInput"
                className="block text-xs font-bold text-slate-700 dark:text-slate-300"
              >
                Separador (opcional)
              </label>
              {separador.trim() && !digitando && (
                <button
                  type="button"
                  onClick={() => {
                    userClearedSepRef.current = true;
                    setSeparador('');
                    setSepFilterActive(false);
                  }}
                  className="text-[10.5px] font-semibold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                >
                  Limpar
                </button>
              )}
            </div>
            {digitando ? (
              <div className="px-3 py-2.5 rounded-xl border border-orange-200 dark:border-orange-800/80 bg-orange-50/70 dark:bg-orange-950/30 text-[11px] font-semibold text-orange-700 dark:text-orange-300 flex items-center gap-2">
                <Keyboard className="w-3.5 h-3.5 shrink-0 text-orange-600 dark:text-orange-400" />
                <span>
                  Pedido ficará em digitação (sem separador) e a ordem da fila será mantida até o ADM liberar na planilha.
                </span>
              </div>
            ) : (
              <>
            {preSeparatorQueue.queue.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 text-[10.5px]">
                <span className="font-bold text-slate-500 dark:text-slate-400">
                  Fila livre:
                </span>
                {preSeparatorQueue.queue.map((qName, idx) => {
                  const isPicked = normalizeSeparatorName(separador) === qName;
                  return (
                    <button
                      key={qName}
                      type="button"
                      onClick={() => {
                        userClearedSepRef.current = false;
                        setSeparador(qName);
                        setSepFilterActive(false);
                        setShowSepDropdown(false);
                      }}
                      className={`inline-flex items-center gap-1 px-2 py-0.5 rounded-md border text-[10.5px] font-bold uppercase cursor-pointer transition ${
                        isPicked
                          ? 'border-blue-500 bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                          : 'border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-blue-400'
                      }`}
                    >
                      <span className="font-['JetBrains_Mono',monospace] text-[9.5px] text-blue-600 dark:text-blue-400">
                        {idx + 1}º
                      </span>
                      <span>{qName}</span>
                    </button>
                  );
                })}
              </div>
            )}
            <div className="relative">
              <input
                id="registerSeparadorInput"
                type="text"
                autoComplete="off"
                placeholder="Clique para escolher ou digite um nome"
                value={separador}
                onFocus={() => {
                  setSepFilterActive(false);
                  setShowSepDropdown(true);
                }}
                onClick={() => {
                  setSepFilterActive(false);
                  setShowSepDropdown(true);
                }}
                onChange={e => {
                  const val = e.target.value.toUpperCase();
                  if (val.trim()) userClearedSepRef.current = false;
                  setSeparador(val);
                  setSepFilterActive(true);
                  setShowSepDropdown(true);
                }}
                onKeyDown={e => {
                  if (e.key === 'Escape') setShowSepDropdown(false);
                }}
                maxLength={80}
                className="w-full h-10 pl-3 pr-9 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold uppercase text-slate-900 dark:text-slate-100 placeholder:normal-case placeholder:font-normal placeholder:text-slate-400 outline-none focus:border-blue-500 transition"
              />
              <button
                type="button"
                tabIndex={-1}
                aria-label="Mostrar separadores salvos"
                onClick={() => {
                  setSepFilterActive(false);
                  setShowSepDropdown(prev => !prev);
                }}
                className="absolute right-2 top-1/2 -translate-y-1/2 h-6 w-6 rounded-md inline-flex items-center justify-center text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              >
                <ChevronDown
                  className={`w-4 h-4 transition-transform ${showSepDropdown ? 'rotate-180' : ''}`}
                />
              </button>

              {showSepDropdown && savedSeparators.length > 0 && (
                <div
                  role="listbox"
                  aria-label="Separadores salvos"
                  className="absolute left-0 right-0 top-full mt-1 z-20 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xl max-h-44 overflow-y-auto py-1"
                >
                  {separatorOptions.length === 0 ? (
                    <div className="px-3 py-2 text-xs text-slate-500 dark:text-slate-400">
                      Nenhum nome salvo corresponde à busca.
                    </div>
                  ) : (
                    separatorOptions.map(sep => {
                      const isSelected = normalizeSeparatorName(separador) === sep;
                      return (
                        <button
                          key={sep}
                          type="button"
                          role="option"
                          aria-selected={isSelected}
                          onMouseDown={e => e.preventDefault()}
                          onClick={() => {
                            userClearedSepRef.current = false;
                            setSeparador(sep);
                            setSepFilterActive(false);
                            setShowSepDropdown(false);
                          }}
                          className={`w-full px-3 py-2 text-left text-xs font-semibold uppercase flex items-center justify-between gap-2 cursor-pointer transition ${
                            isSelected
                              ? 'bg-blue-50 dark:bg-blue-950/60 text-blue-700 dark:text-blue-300'
                              : 'text-slate-800 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800'
                          }`}
                        >
                          <span className="truncate">{sep}</span>
                          {isSelected && <Check className="w-3.5 h-3.5 shrink-0 text-blue-600 dark:text-blue-400" />}
                        </button>
                      );
                    })
                  )}
                </div>
              )}
            </div>
              </>
            )}
          </div>

          {/* Priority toggle + optional description */}
          <div
            className={`rounded-xl border p-3 space-y-2.5 transition-colors ${
              prioridade
                ? 'border-red-300 dark:border-red-800/80 bg-red-50/70 dark:bg-red-950/30'
                : 'border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-800/40'
            }`}
          >
            <label className="flex items-start gap-2.5 cursor-pointer select-none">
              <input
                id="registerPrioridadeCheckbox"
                type="checkbox"
                checked={prioridade}
                onChange={e => {
                  const checked = e.target.checked;
                  setPrioridade(checked);
                  if (checked) {
                    setTimeout(() => priorityObsRef.current?.focus(), 20);
                  }
                }}
                className="mt-0.5 w-4 h-4 accent-red-600 rounded cursor-pointer shrink-0"
              />
              <div className="min-w-0">
                <span
                  className={`text-xs font-bold inline-flex items-center gap-1.5 leading-tight ${
                    prioridade
                      ? 'text-red-700 dark:text-red-300'
                      : 'text-slate-800 dark:text-slate-200'
                  }`}
                >
                  <AlertTriangle
                    className={`w-3.5 h-3.5 shrink-0 ${
                      prioridade ? 'text-red-600 dark:text-red-400' : 'text-slate-400 dark:text-slate-500'
                    }`}
                  />
                  <span>Marcar como prioridade</span>
                </span>
                <p
                  className={`text-[10.5px] mt-0.5 leading-snug ${
                    prioridade
                      ? 'text-red-700/80 dark:text-red-300/80'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  Destaca o pedido em vermelho na planilha de separação.
                </p>
              </div>
            </label>

            {prioridade && (
              <div className="space-y-1 pt-0.5">
                <div className="flex items-center justify-between gap-2">
                  <label
                    htmlFor="registerPriorityObsInput"
                    className="block text-[11px] font-bold text-red-800 dark:text-red-300"
                  >
                    Descrição da prioridade / Observação (opcional)
                  </label>
                  <span className="text-[10px] font-['JetBrains_Mono',monospace] tabular-nums text-red-600/80 dark:text-red-400/80">
                    {obs.length}/120
                  </span>
                </div>
                <input
                  ref={priorityObsRef}
                  id="registerPriorityObsInput"
                  type="text"
                  autoComplete="off"
                  maxLength={120}
                  value={obs}
                  onChange={e => setObs(e.target.value.toUpperCase())}
                  placeholder="Ex: Entrega urgente, retirar até 14h..."
                  className="w-full h-9 px-3 rounded-lg border border-red-200 dark:border-red-800 bg-white dark:bg-slate-900 text-xs font-semibold uppercase text-slate-900 dark:text-slate-100 placeholder:normal-case placeholder:font-normal placeholder:text-slate-400 dark:placeholder:text-slate-500 outline-none focus:border-red-500 focus:ring-2 focus:ring-red-500/15 transition"
                />
              </div>
            )}
          </div>

          {/* Em digitação toggle */}
          <div
            className={`rounded-xl border p-3 transition-colors ${
              digitando
                ? 'border-orange-300 dark:border-orange-800/80 bg-orange-50/75 dark:bg-orange-950/30'
                : 'border-slate-200 dark:border-slate-700/80 bg-slate-50/70 dark:bg-slate-800/40'
            }`}
          >
            <label className="flex items-start gap-2.5 cursor-pointer select-none">
              <input
                id="registerDigitandoCheckbox"
                type="checkbox"
                checked={digitando}
                onChange={e => {
                  const checked = e.target.checked;
                  setDigitando(checked);
                  if (checked) {
                    setSeparador('');
                    setSepFilterActive(false);
                    setShowSepDropdown(false);
                  } else if (preSeparatorQueue.queue.length > 0) {
                    setSeparador(prev => (prev.trim() ? prev : preSeparatorQueue.queue[0]));
                  }
                }}
                className="mt-0.5 w-4 h-4 accent-orange-500 rounded cursor-pointer shrink-0"
              />
              <div className="min-w-0">
                <span
                  className={`text-xs font-bold inline-flex items-center gap-1.5 leading-tight ${
                    digitando
                      ? 'text-orange-700 dark:text-orange-300'
                      : 'text-slate-800 dark:text-slate-200'
                  }`}
                >
                  <Keyboard
                    className={`w-3.5 h-3.5 shrink-0 ${
                      digitando
                        ? 'text-orange-600 dark:text-orange-400'
                        : 'text-slate-400 dark:text-slate-500'
                    }`}
                  />
                  <span>Marcar como em digitação</span>
                </span>
                <p
                  className={`text-[10.5px] mt-0.5 leading-snug ${
                    digitando
                      ? 'text-orange-700/80 dark:text-orange-300/80'
                      : 'text-slate-500 dark:text-slate-400'
                  }`}
                >
                  Mantém o cliente em laranja (70%) e evita que o separador pegue o pedido até o ADM liberar. A ordem da fila permanece.
                </p>
              </div>
            </label>
          </div>

          {error && (
            <div className="px-3 py-2 rounded-xl bg-rose-50 dark:bg-rose-950/40 border border-rose-200 dark:border-rose-800 text-xs text-rose-700 dark:text-rose-300">
              {error}
            </div>
          )}

          <div className="flex items-center justify-end gap-2 pt-2 border-t border-slate-100 dark:border-slate-800">
            <button
              type="button"
              onClick={onClose}
              disabled={submitting}
              className="h-9 px-3.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-bold text-slate-600 dark:text-slate-300 cursor-pointer"
            >
              Cancelar
            </button>
            <button
              type="submit"
              disabled={submitting || loadingList || isFull}
              className="h-9 px-4 rounded-xl bg-emerald-600 hover:bg-emerald-700 disabled:opacity-55 text-white text-xs font-bold inline-flex items-center gap-1.5 shadow-sm cursor-pointer"
            >
              {submitting ? (
                <>
                  <Loader2 className="w-3.5 h-3.5 animate-spin" />
                  <span>{submittingLabel}</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>{confirmLabel}</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
