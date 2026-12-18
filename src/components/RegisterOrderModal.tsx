import React, { useState, useEffect, useMemo } from 'react';
import { ClipboardList, X, CheckCircle2, AlertCircle, Loader2 } from 'lucide-react';
import { DailyOrderControlData } from '../types';
import {
  fetchCurrentOrderControl,
  registerClientInOrderControl
} from '../utils/orderControlService';

export interface RegisterClientTarget {
  code: string;
  name: string;
}

interface RegisterOrderModalProps {
  target: RegisterClientTarget | null;
  onClose: () => void;
  onSuccess: (assignedPedido: number, clienteText: string) => void;
}

export const RegisterOrderModal: React.FC<RegisterOrderModalProps> = ({
  target,
  onClose,
  onSuccess
}) => {
  const [loadingList, setLoadingList] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [currentData, setCurrentData] = useState<DailyOrderControlData | null>(null);
  const [separador, setSeparador] = useState('');
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!target) return;
    let active = true;
    setSeparador('');
    setError(null);
    setLoadingList(true);

    fetchCurrentOrderControl({ isAdmin: true })
      .then(res => {
        if (!active) return;
        setCurrentData(res.data);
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
    if (!currentData) return [];
    const set = new Set<string>();
    currentData.rows.forEach(r => {
      const s = r.separador.trim().toUpperCase();
      if (s) set.add(s);
    });
    return Array.from(set).sort();
  }, [currentData]);

  if (!target) return null;

  const isFull = nextAvailableSlot === -1;

  const handleConfirm = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting || isFull) return;

    setSubmitting(true);
    setError(null);
    try {
      const res = await registerClientInOrderControl({
        code: target.code,
        name: target.name,
        separador
      });
      onSuccess(res.assignedPedido, res.clienteText);
    } catch (err: any) {
      setError(err?.message || 'Não foi possível registrar na lista.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 bg-slate-950/55 backdrop-blur-xs flex items-center justify-center p-4"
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
                Registrar no Controle de Pedidos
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
            <div className="text-sm font-extrabold text-slate-900 dark:text-white break-words">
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

          {/* Optional Separator input */}
          <div className="space-y-1.5">
            <label
              htmlFor="registerSeparadorInput"
              className="block text-xs font-bold text-slate-700 dark:text-slate-300"
            >
              Separador (opcional)
            </label>
            <input
              id="registerSeparadorInput"
              type="text"
              list="register-separador-suggestions"
              placeholder="Ex: MAY, MARCOS (pode deixar em branco)"
              value={separador}
              onChange={e => setSeparador(e.target.value.toUpperCase())}
              maxLength={80}
              className="w-full h-10 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-semibold uppercase text-slate-900 dark:text-slate-100 placeholder:normal-case placeholder:font-normal placeholder:text-slate-400 outline-none focus:border-blue-500 transition"
            />
            <datalist id="register-separador-suggestions">
              {separatorOptions.map((sep, idx) => (
                <option key={idx} value={sep} />
              ))}
            </datalist>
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
                  <span>Registrando...</span>
                </>
              ) : (
                <>
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>Confirmar Registro</span>
                </>
              )}
            </button>
          </div>
        </form>
      </div>
    </div>
  );
};
