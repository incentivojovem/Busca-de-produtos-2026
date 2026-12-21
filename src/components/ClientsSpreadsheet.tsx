import React, { useState, useMemo, useDeferredValue, useEffect, useRef } from 'react';
import {
  Search,
  Pencil,
  Check,
  X,
  Trash2,
  ArrowUpDown,
  ArrowUp,
  ArrowDown,
  Loader2,
  Filter,
  ChevronLeft,
  ChevronRight,
  ChevronsLeft,
  ChevronsRight
} from 'lucide-react';
import { DataRow, RecordCategory } from '../types';
import {
  fields,
  rowValue,
  rowName,
  checkDuplicate,
  generateSearchTokens,
  findExistingKey,
  norm,
  compact
} from '../utils/searchEngine';
import { db } from '../firebase';
import {
  doc,
  setDoc,
  deleteDoc,
  updateDoc,
  increment,
  serverTimestamp
} from 'firebase/firestore';

interface ClientsSpreadsheetProps {
  clients: DataRow[];
  currentUser: { uid: string; email?: string } | null;
  onSaveRecord: (savedRow: DataRow, category: RecordCategory, isEditing: boolean) => void;
  onDeleteRecord: (docId: string, category: RecordCategory) => void;
  onToast: (msg: string) => void;
  formatCepInput: (value: string) => string;
}

const CLIENT_FIELDS = fields.clientes;

type SortDirection = 'asc' | 'desc';

interface ColumnMeta {
  key: string;
  label: string;
  thClass: string;
  tdClass: string;
  inputClass?: string;
  align?: 'left' | 'center' | 'right';
}

const COLUMN_META: Record<string, ColumnMeta> = {
  'Código': {
    key: 'Código',
    label: 'Código',
    thClass: 'w-[74px] min-w-[74px]',
    tdClass: 'w-[74px] min-w-[74px] font-mono font-semibold'
  },
  'Razão Social': {
    key: 'Razão Social',
    label: 'Razão Social',
    thClass: 'min-w-[180px] max-w-[230px]',
    tdClass: 'min-w-[180px] max-w-[230px] font-medium'
  },
  'Nome Fantasia': {
    key: 'Nome Fantasia',
    label: 'Nome Fantasia',
    thClass: 'min-w-[130px] max-w-[175px]',
    tdClass: 'min-w-[130px] max-w-[175px]'
  },
  'CNPJ': {
    key: 'CNPJ',
    label: 'CNPJ / CPF',
    thClass: 'w-[126px] min-w-[126px]',
    tdClass: 'w-[126px] min-w-[126px] font-mono'
  },
  'Telefone': {
    key: 'Telefone',
    label: 'Telefone',
    thClass: 'w-[104px] min-w-[104px]',
    tdClass: 'w-[104px] min-w-[104px] whitespace-nowrap'
  },
  'CEP': {
    key: 'CEP',
    label: 'CEP',
    thClass: 'w-[78px] min-w-[78px]',
    tdClass: 'w-[78px] min-w-[78px] font-mono whitespace-nowrap'
  },
  'Endereço': {
    key: 'Endereço',
    label: 'Endereço',
    thClass: 'min-w-[165px] max-w-[220px]',
    tdClass: 'min-w-[165px] max-w-[220px]'
  },
  'Bairro': {
    key: 'Bairro',
    label: 'Bairro',
    thClass: 'min-w-[95px] max-w-[130px]',
    tdClass: 'min-w-[95px] max-w-[130px]'
  },
  'Cidade': {
    key: 'Cidade',
    label: 'Cidade',
    thClass: 'min-w-[95px] max-w-[130px]',
    tdClass: 'min-w-[95px] max-w-[130px]'
  },
  'UF': {
    key: 'UF',
    label: 'UF',
    thClass: 'w-[40px] min-w-[40px] text-center',
    tdClass: 'w-[40px] min-w-[40px] text-center uppercase font-semibold',
    inputClass: 'uppercase text-center',
    align: 'center'
  },
  'Vendedor': {
    key: 'Vendedor',
    label: 'Vendedor',
    thClass: 'min-w-[92px] max-w-[130px]',
    tdClass: 'min-w-[92px] max-w-[130px]'
  },
  'Limite de Crédito': {
    key: 'Limite de Crédito',
    label: 'Limite Crédito',
    thClass: 'w-[96px] min-w-[96px] text-right',
    tdClass: 'w-[96px] min-w-[96px] text-right font-mono whitespace-nowrap',
    inputClass: 'text-right',
    align: 'right'
  }
};

const PAGE_SIZE = 31;

export const ClientsSpreadsheet: React.FC<ClientsSpreadsheetProps> = ({
  clients,
  currentUser,
  onSaveRecord,
  onDeleteRecord,
  onToast,
  formatCepInput
}) => {
  const [filterQuery, setFilterQuery] = useState('');
  const deferredFilter = useDeferredValue(filterQuery);
  const [onlyMissingCep, setOnlyMissingCep] = useState(false);
  const [sortField, setSortField] = useState<string>('Código');
  const [sortDir, setSortDir] = useState<SortDirection>('asc');
  const [currentPage, setCurrentPage] = useState(1);
  const tableContainerRef = useRef<HTMLDivElement>(null);

  const [editingDocId, setEditingDocId] = useState<string | null>(null);
  const [editingOriginal, setEditingOriginal] = useState<DataRow | null>(null);
  const [draft, setDraft] = useState<Record<string, string>>({});
  const [focusField, setFocusField] = useState<string | null>(null);
  const [savingDocId, setSavingDocId] = useState<string | null>(null);
  const [deletingDocId, setDeletingDocId] = useState<string | null>(null);
  const [notice, setNotice] = useState<{ text: string; type: 'ok' | 'err' } | null>(null);

  // Build normalized rows with all registration fields extracted once per clients change
  const preparedRows = useMemo(() => {
    return clients.map(row => {
      const values: Record<string, string> = {};
      for (const f of CLIENT_FIELDS) {
        const raw = rowValue(row, f);
        values[f] = f === 'CEP' && raw ? formatCepInput(raw) : raw;
      }
      const searchBlob = norm(
        CLIENT_FIELDS.map(f => values[f] || '').join(' ')
      );
      const compactBlob = compact(
        CLIENT_FIELDS.map(f => values[f] || '').join(' ')
      );
      return {
        row,
        docId: String(row._docId || ''),
        values,
        searchBlob,
        compactBlob,
        hasCep: Boolean(compact(values['CEP']))
      };
    });
  }, [clients, formatCepInput]);

  // Filter & sort rows
  const displayedRows = useMemo(() => {
    const q = deferredFilter.trim();
    const nq = norm(q);
    const cq = compact(q);
    const words = nq.split(/\s+/).filter(Boolean);

    let list = preparedRows;
    if (onlyMissingCep) {
      list = list.filter(it => !it.hasCep);
    }
    if (nq || cq) {
      list = list.filter(it => {
        if (it.searchBlob.includes(nq)) return true;
        if (cq && it.compactBlob.includes(cq)) return true;
        if (words.length > 1 && words.every(w => it.searchBlob.includes(w))) return true;
        return false;
      });
    }

    const sorted = [...list];
    sorted.sort((a, b) => {
      const av = (a.values[sortField] || '').trim();
      const bv = (b.values[sortField] || '').trim();
      if (!av && !bv) return 0;
      if (!av) return 1;
      if (!bv) return -1;
      const cmp = av.localeCompare(bv, 'pt-BR', { numeric: true, sensitivity: 'base' });
      return sortDir === 'asc' ? cmp : -cmp;
    });

    return sorted;
  }, [preparedRows, deferredFilter, onlyMissingCep, sortField, sortDir]);

  // Reset to page 1 when filter or sorting changes
  useEffect(() => {
    setCurrentPage(1);
  }, [deferredFilter, onlyMissingCep, sortField, sortDir]);

  const totalFiltered = displayedRows.length;
  const totalPages = Math.max(1, Math.ceil(totalFiltered / PAGE_SIZE));
  const safePage = Math.min(currentPage, totalPages);
  const startIndex = (safePage - 1) * PAGE_SIZE;
  const endIndex = Math.min(startIndex + PAGE_SIZE, totalFiltered);
  const paginatedRows = useMemo(
    () => displayedRows.slice(startIndex, endIndex),
    [displayedRows, startIndex, endIndex]
  );

  // Keep currentPage valid if deletions reduce total pages
  useEffect(() => {
    if (currentPage > totalPages) {
      setCurrentPage(totalPages);
    }
  }, [currentPage, totalPages]);

  const goToPage = (page: number) => {
    const next = Math.max(1, Math.min(totalPages, page));
    if (next === safePage) return;
    if (editingDocId && !savingDocId) {
      setEditingDocId(null);
      setEditingOriginal(null);
      setDraft({});
      setFocusField(null);
    }
    setCurrentPage(next);
    if (tableContainerRef.current) {
      tableContainerRef.current.scrollTop = 0;
    }
  };

  // Auto-clear transient notice
  useEffect(() => {
    if (!notice) return;
    const t = window.setTimeout(() => setNotice(null), 5000);
    return () => window.clearTimeout(t);
  }, [notice]);

  const handleSort = (field: string) => {
    if (sortField === field) {
      setSortDir(prev => (prev === 'asc' ? 'desc' : 'asc'));
    } else {
      setSortField(field);
      setSortDir('asc');
    }
  };

  const handleStartEdit = (item: (typeof preparedRows)[number], targetField?: string) => {
    if (savingDocId) return;
    if (!item.docId) {
      setNotice({ text: 'Este cliente não possui identificador válido para edição.', type: 'err' });
      return;
    }
    setEditingDocId(item.docId);
    setEditingOriginal(item.row);
    const nextDraft: Record<string, string> = {};
    CLIENT_FIELDS.forEach(f => {
      nextDraft[f] = item.values[f] || '';
    });
    setDraft(nextDraft);
    setFocusField(targetField || 'Razão Social');
    setNotice(null);
  };

  const handleCancelEdit = () => {
    if (savingDocId) return;
    setEditingDocId(null);
    setEditingOriginal(null);
    setDraft({});
    setFocusField(null);
  };

  const handleDraftChange = (field: string, value: string) => {
    const nextVal = field === 'CEP' ? formatCepInput(value) : field === 'UF' ? value.toUpperCase().slice(0, 2) : value;
    setDraft(prev => ({ ...prev, [field]: nextVal }));
  };

  const handleSaveRow = async () => {
    if (!editingDocId || !editingOriginal) return;

    const hasValues = Object.values(draft).some(v => v && v.trim());
    if (!hasValues) {
      setNotice({ text: 'Preencha pelo menos um campo antes de salvar.', type: 'err' });
      return;
    }

    const duplicate = checkDuplicate(draft, 'clientes', clients, editingDocId);
    if (duplicate) {
      const msg = `Já existe outro cliente com o mesmo ${duplicate.label}. Deseja salvar mesmo assim?`;
      if (!window.confirm(msg)) {
        return;
      }
    }

    setSavingDocId(editingDocId);
    setNotice(null);

    try {
      const now: Record<string, any> = Object.fromEntries(
        Object.entries(editingOriginal).filter(([k]) => !k.startsWith('_'))
      );
      const usedKeys = new Set<string>();
      Object.entries(draft).forEach(([k, v]) => {
        const candidateKey = findExistingKey(now, k);
        const targetKey = usedKeys.has(candidateKey) ? k : candidateKey;
        usedKeys.add(targetKey);
        now[targetKey] = String(v ?? '').trim();
      });

      const tokens = generateSearchTokens(now);

      try {
        await setDoc(
          doc(db, 'syncedClients', String(editingDocId)),
          {
            data: now,
            searchTokens: tokens,
            updatedAt: serverTimestamp(),
            updatedByUid: currentUser?.uid || 'anonymous',
            updatedByEmail: currentUser?.email || ''
          },
          { merge: true }
        );
      } catch (err) {
        console.warn('Firestore setDoc notice (using local update):', err);
      }

      const localRow: DataRow = {
        ...now,
        _docId: editingDocId,
        _sheetTitle: editingOriginal._sheetTitle || 'Clientes',
        _category: 'clientes',
        _groupName: editingOriginal._groupName || 'default'
      };

      onSaveRecord(localRow, 'clientes', true);
      const displayName = draft['Razão Social'] || draft['Nome Fantasia'] || draft['Código'] || 'Cliente';
      setNotice({ text: `Alterações salvas: ${displayName}.`, type: 'ok' });
      onToast('Cliente atualizado com sucesso.');
      setEditingDocId(null);
      setEditingOriginal(null);
      setDraft({});
      setFocusField(null);
    } catch (e: any) {
      console.error(e);
      setNotice({
        text: 'Erro ao salvar alterações: ' + (e?.message || e?.code || String(e)),
        type: 'err'
      });
    } finally {
      setSavingDocId(null);
    }
  };

  const handleDeleteRow = async (item: (typeof preparedRows)[number]) => {
    if (!item.docId || savingDocId || deletingDocId) return;
    const name = rowName(item.row, 'clientes');
    const code = item.values['Código'];
    const detail = code ? `Código: ${code} — ${name}` : name;

    if (!window.confirm(`Excluir este cliente?\n\n${detail}\n\nEsta ação não pode ser desfeita.`)) {
      return;
    }

    setDeletingDocId(item.docId);
    try {
      try {
        await deleteDoc(doc(db, 'syncedClients', String(item.docId)));
        const metaRef = doc(db, 'spreadsheetSyncMetadata', 'clientes');
        await updateDoc(metaRef, {
          totalRows: increment(-1),
          lastUpdatedAt: serverTimestamp()
        }).catch(() => undefined);
      } catch (err) {
        console.warn('Firestore remote delete notice (fallback to local):', err);
      }

      onDeleteRecord(item.docId, 'clientes');
      if (editingDocId === item.docId) {
        setEditingDocId(null);
        setEditingOriginal(null);
        setDraft({});
        setFocusField(null);
      }
      setNotice({ text: `Cliente excluído: ${name}.`, type: 'ok' });
      onToast('Cliente excluído com sucesso.');
    } catch (e: any) {
      console.error(e);
      setNotice({
        text: 'Não foi possível excluir: ' + (e?.message || e?.code || 'erro'),
        type: 'err'
      });
    } finally {
      setDeletingDocId(null);
    }
  };

  const handleInputKeyDown = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      handleSaveRow();
    } else if (e.key === 'Escape') {
      e.preventDefault();
      handleCancelEdit();
    }
  };

  const missingCepCount = useMemo(
    () => preparedRows.reduce((acc, it) => acc + (it.hasCep ? 0 : 1), 0),
    [preparedRows]
  );

  return (
    <div className="flex flex-col flex-1 min-h-0 px-3 sm:px-5 pt-2 pb-3 gap-2">
      {/* Compact Spreadsheet Toolbar */}
      <div className="flex flex-wrap items-center gap-2 shrink-0 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-2.5 py-2">
        <div className="relative flex-1 min-w-[200px] max-w-md">
          <Search className="w-3.5 h-3.5 text-slate-400 absolute left-2.5 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            type="search"
            value={filterQuery}
            onChange={e => setFilterQuery(e.target.value)}
            placeholder="Filtrar por código, razão social, CNPJ, cidade, vendedor, CEP..."
            className="w-full h-7 pl-8 pr-7 text-[11px] rounded-md border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-900 dark:text-slate-100 placeholder:text-slate-400 outline-none focus:border-blue-500 focus:ring-2 focus:ring-blue-500/15"
          />
          {filterQuery && (
            <button
              type="button"
              onClick={() => setFilterQuery('')}
              className="absolute right-1.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600 dark:hover:text-slate-200 cursor-pointer"
              title="Limpar filtro"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          )}
        </div>

        <button
          type="button"
          onClick={() => setOnlyMissingCep(prev => !prev)}
          className={`inline-flex items-center gap-1 h-7 px-2.5 rounded-md border text-[10.5px] font-bold transition cursor-pointer shrink-0 ${
            onlyMissingCep
              ? 'bg-amber-100 dark:bg-amber-950/60 border-amber-400 dark:border-amber-700 text-amber-800 dark:text-amber-300'
              : 'bg-white dark:bg-slate-800 border-slate-300 dark:border-slate-700 text-slate-600 dark:text-slate-300 hover:border-blue-300 dark:hover:border-blue-600'
          }`}
          title="Filtrar apenas clientes sem CEP preenchido"
        >
          <Filter className="w-3 h-3" />
          Sem CEP ({missingCepCount})
        </button>

        <div className="flex items-center gap-2 ml-auto text-[10.5px] text-slate-500 dark:text-slate-400 font-semibold tabular-nums">
          <span>
            {totalFiltered === 0 ? (
              <>
                Exibindo <strong className="text-slate-900 dark:text-slate-100">0</strong> de{' '}
                <strong className="text-slate-900 dark:text-slate-100">{clients.length}</strong> cliente(s)
              </>
            ) : (
              <>
                Exibindo{' '}
                <strong className="text-slate-900 dark:text-slate-100">
                  {startIndex + 1}–{endIndex}
                </strong>{' '}
                de <strong className="text-slate-900 dark:text-slate-100">{totalFiltered}</strong>
                {totalFiltered !== clients.length && (
                  <span className="text-slate-400 dark:text-slate-500">
                    {' '}
                    (total: {clients.length})
                  </span>
                )}{' '}
                cliente(s)
              </>
            )}
          </span>
          {editingDocId && (
            <span className="hidden sm:inline-flex items-center px-1.5 py-0.5 rounded bg-blue-50 dark:bg-blue-950/70 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800 text-[10px] font-bold">
              Editando linha · Enter salva · Esc cancela
            </span>
          )}
        </div>
      </div>

      {notice && (
        <div
          className={`shrink-0 px-3 py-1.5 rounded-md border text-[11px] font-medium flex items-center justify-between gap-2 ${
            notice.type === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/50 border-emerald-200 dark:border-emerald-800 text-emerald-800 dark:text-emerald-300'
              : 'bg-rose-50 dark:bg-rose-950/50 border-rose-200 dark:border-rose-800 text-rose-800 dark:text-rose-300'
          }`}
        >
          <span>{notice.text}</span>
          <button
            type="button"
            onClick={() => setNotice(null)}
            className="opacity-70 hover:opacity-100 cursor-pointer"
            aria-label="Fechar aviso"
          >
            <X className="w-3.5 h-3.5" />
          </button>
        </div>
      )}

      {/* Spreadsheet Grid */}
      <div
        ref={tableContainerRef}
        className="flex-1 min-h-0 overflow-auto rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-900 shadow-xs"
      >
        <table className="w-full border-collapse text-[10.5px] leading-tight text-slate-800 dark:text-slate-200">
          <thead className="sticky top-0 z-20 bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 shadow-[0_1px_0_0_rgba(148,163,184,0.45)]">
            <tr>
              <th className="sticky left-0 z-30 bg-slate-100 dark:bg-slate-800 border-r border-b border-slate-300 dark:border-slate-700 px-1 py-1.5 text-center font-black w-[34px] min-w-[34px] text-[10px] text-slate-500 dark:text-slate-400">
                #
              </th>
              {CLIENT_FIELDS.map(fieldName => {
                const meta = COLUMN_META[fieldName] || {
                  key: fieldName,
                  label: fieldName,
                  thClass: 'min-w-[100px]',
                  tdClass: 'min-w-[100px]'
                };
                const isSorted = sortField === fieldName;
                return (
                  <th
                    key={fieldName}
                    onClick={() => handleSort(fieldName)}
                    className={`border-r border-b border-slate-300 dark:border-slate-700 px-1.5 py-1.5 font-extrabold text-[10px] uppercase tracking-tight whitespace-nowrap select-none cursor-pointer hover:bg-slate-200/70 dark:hover:bg-slate-700/70 transition ${
                      meta.align === 'center'
                        ? 'text-center'
                        : meta.align === 'right'
                        ? 'text-right'
                        : 'text-left'
                    } ${meta.thClass}`}
                    title={`Ordenar por ${fieldName}`}
                  >
                    <span className="inline-flex items-center gap-0.5 max-w-full">
                      <span className="truncate">{meta.label}</span>
                      {isSorted ? (
                        sortDir === 'asc' ? (
                          <ArrowUp className="w-2.5 h-2.5 shrink-0 text-blue-600 dark:text-blue-400" />
                        ) : (
                          <ArrowDown className="w-2.5 h-2.5 shrink-0 text-blue-600 dark:text-blue-400" />
                        )
                      ) : (
                        <ArrowUpDown className="w-2.5 h-2.5 shrink-0 opacity-30" />
                      )}
                    </span>
                  </th>
                );
              })}
              <th className="sticky right-0 z-30 bg-slate-100 dark:bg-slate-800 border-l border-b border-slate-300 dark:border-slate-700 px-1.5 py-1.5 text-center font-extrabold text-[10px] uppercase tracking-tight w-[108px] min-w-[108px] whitespace-nowrap">
                Ações
              </th>
            </tr>
          </thead>

          <tbody>
            {paginatedRows.length === 0 ? (
              <tr>
                <td
                  colSpan={CLIENT_FIELDS.length + 2}
                  className="py-12 px-4 text-center text-slate-500 dark:text-slate-400 text-xs"
                >
                  {clients.length === 0
                    ? 'Nenhum cliente cadastrado no banco de dados.'
                    : 'Nenhum cliente encontrado para o filtro aplicado.'}
                </td>
              </tr>
            ) : (
              paginatedRows.map((item, idx) => {
                const isEditing = editingDocId === item.docId;
                const isSaving = savingDocId === item.docId;
                const isDeleting = deletingDocId === item.docId;
                const rowBg = isEditing
                  ? 'bg-blue-50 dark:bg-blue-950/45'
                  : idx % 2 === 0
                  ? 'bg-white dark:bg-slate-900'
                  : 'bg-slate-50/75 dark:bg-slate-900/50';
                const stickyBg = isEditing
                  ? 'bg-blue-50 dark:bg-slate-900'
                  : idx % 2 === 0
                  ? 'bg-white dark:bg-slate-900'
                  : 'bg-slate-50 dark:bg-slate-900';

                return (
                  <tr
                    key={item.docId || `row_${startIndex + idx}`}
                    className={`${rowBg} ${
                      isEditing
                        ? 'ring-1 ring-inset ring-blue-400/60 dark:ring-blue-500/50'
                        : 'hover:bg-blue-50/50 dark:hover:bg-slate-800/70'
                    } transition-colors`}
                  >
                    <td
                      className={`sticky left-0 z-10 ${stickyBg} border-r border-b border-slate-200 dark:border-slate-800 px-1 py-1 text-center text-[9.5px] font-mono text-slate-400 dark:text-slate-500 tabular-nums`}
                    >
                      {startIndex + idx + 1}
                    </td>

                    {CLIENT_FIELDS.map(fieldName => {
                      const meta = COLUMN_META[fieldName] || {
                        key: fieldName,
                        label: fieldName,
                        thClass: 'min-w-[100px]',
                        tdClass: 'min-w-[100px]'
                      };

                      if (isEditing) {
                        return (
                          <td
                            key={fieldName}
                            className={`border-r border-b border-blue-200 dark:border-blue-800/80 p-0.5 align-middle ${meta.thClass}`}
                          >
                            <input
                              type="text"
                              value={draft[fieldName] ?? ''}
                              onChange={e => handleDraftChange(fieldName, e.target.value)}
                              onKeyDown={handleInputKeyDown}
                              autoFocus={focusField === fieldName}
                              disabled={isSaving}
                              maxLength={fieldName === 'CEP' ? 9 : fieldName === 'UF' ? 2 : undefined}
                              inputMode={fieldName === 'CEP' ? 'numeric' : undefined}
                              placeholder={fieldName}
                              aria-label={fieldName}
                              className={`w-full h-6 px-1.5 text-[10.5px] rounded-[3px] border border-blue-400 dark:border-blue-600 bg-white dark:bg-slate-950 text-slate-900 dark:text-slate-100 outline-none focus:ring-1 focus:ring-blue-500 ${
                                meta.inputClass || ''
                              }`}
                            />
                          </td>
                        );
                      }

                      const val = item.values[fieldName] || '';
                      const isMissingCep = fieldName === 'CEP' && !val;

                      return (
                        <td
                          key={fieldName}
                          onDoubleClick={() => handleStartEdit(item, fieldName)}
                          title={val ? `${fieldName}: ${val} (duplo clique para editar)` : `Sem ${fieldName} (duplo clique para editar)`}
                          className={`border-r border-b border-slate-200 dark:border-slate-800 px-1.5 py-1 truncate align-middle cursor-text ${meta.tdClass} ${
                            isMissingCep ? 'text-amber-600/80 dark:text-amber-400/80 italic' : ''
                          }`}
                        >
                          {val || (isMissingCep ? '—' : '')}
                        </td>
                      );
                    })}

                    <td
                      className={`sticky right-0 z-10 ${stickyBg} border-l border-b border-slate-200 dark:border-slate-800 px-1 py-0.5 text-center align-middle whitespace-nowrap`}
                    >
                      {isEditing ? (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={handleSaveRow}
                            disabled={isSaving}
                            className="inline-flex items-center gap-0.5 h-6 px-2 rounded bg-emerald-600 hover:bg-emerald-700 disabled:opacity-60 text-white text-[10px] font-bold cursor-pointer transition"
                            title="Salvar edição (Enter)"
                          >
                            {isSaving ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Check className="w-3 h-3" />
                            )}
                            Salvar
                          </button>
                          <button
                            type="button"
                            onClick={handleCancelEdit}
                            disabled={isSaving}
                            className="inline-flex items-center justify-center h-6 w-6 rounded border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-700 cursor-pointer transition"
                            title="Cancelar edição (Esc)"
                            aria-label="Cancelar edição"
                          >
                            <X className="w-3 h-3" />
                          </button>
                        </div>
                      ) : (
                        <div className="inline-flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => handleStartEdit(item)}
                            disabled={Boolean(savingDocId)}
                            className="inline-flex items-center gap-0.5 h-6 px-2 rounded bg-blue-600 hover:bg-blue-700 disabled:opacity-50 text-white text-[10px] font-bold cursor-pointer transition"
                            title="Editar este cliente"
                          >
                            <Pencil className="w-2.5 h-2.5" />
                            Editar
                          </button>
                          <button
                            type="button"
                            onClick={() => handleDeleteRow(item)}
                            disabled={isDeleting || Boolean(savingDocId)}
                            className="inline-flex items-center justify-center h-6 w-6 rounded border border-rose-200 dark:border-rose-800/80 bg-white dark:bg-slate-800 text-rose-600 dark:text-rose-400 hover:bg-rose-50 dark:hover:bg-rose-950/60 disabled:opacity-50 cursor-pointer transition"
                            title="Excluir este cliente"
                            aria-label="Excluir cliente"
                          >
                            {isDeleting ? (
                              <Loader2 className="w-3 h-3 animate-spin" />
                            ) : (
                              <Trash2 className="w-3 h-3" />
                            )}
                          </button>
                        </div>
                      )}
                    </td>
                  </tr>
                );
              })
            )}
          </tbody>
        </table>
      </div>

      {/* Pagination Footer (31 clients per page) */}
      <div className="shrink-0 flex flex-wrap items-center justify-between gap-2 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-lg px-3 py-1.5 text-[11px] text-slate-600 dark:text-slate-300">
        <span className="tabular-nums font-medium">
          {totalFiltered === 0 ? (
            'Nenhum cliente para exibir'
          ) : (
            <>
              Mostrando{' '}
              <strong className="text-slate-900 dark:text-slate-100">
                {startIndex + 1}–{endIndex}
              </strong>{' '}
              de <strong className="text-slate-900 dark:text-slate-100">{totalFiltered}</strong>
              {totalFiltered !== clients.length && (
                <span className="text-slate-400 dark:text-slate-500">
                  {' '}
                  (filtrados de {clients.length})
                </span>
              )}{' '}
              · {PAGE_SIZE} por página
            </>
          )}
        </span>

        <div className="flex items-center gap-1 ml-auto">
          <button
            type="button"
            onClick={() => goToPage(1)}
            disabled={safePage <= 1 || Boolean(savingDocId)}
            className="inline-flex items-center justify-center h-7 w-7 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 hover:border-blue-400 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition"
            title="Primeira página"
            aria-label="Primeira página"
          >
            <ChevronsLeft className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => goToPage(safePage - 1)}
            disabled={safePage <= 1 || Boolean(savingDocId)}
            className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 hover:border-blue-400 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer font-bold text-[10.5px] transition"
            title={`Voltar para os ${PAGE_SIZE} clientes anteriores`}
            aria-label="Página anterior"
          >
            <ChevronLeft className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Anterior</span>
          </button>

          <span className="px-2 text-[10.5px] font-bold text-slate-700 dark:text-slate-200 tabular-nums whitespace-nowrap">
            Página {safePage} de {totalPages}
          </span>

          <button
            type="button"
            onClick={() => goToPage(safePage + 1)}
            disabled={safePage >= totalPages || Boolean(savingDocId)}
            className="inline-flex items-center gap-1 h-7 px-2 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 hover:border-blue-400 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer font-bold text-[10.5px] transition"
            title={`Exibir próximos ${PAGE_SIZE} clientes`}
            aria-label="Próxima página"
          >
            <span className="hidden sm:inline">Próximos {PAGE_SIZE}</span>
            <ChevronRight className="w-3.5 h-3.5" />
          </button>

          <button
            type="button"
            onClick={() => goToPage(totalPages)}
            disabled={safePage >= totalPages || Boolean(savingDocId)}
            className="inline-flex items-center justify-center h-7 w-7 rounded-md border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 hover:border-blue-400 disabled:opacity-40 disabled:cursor-not-allowed cursor-pointer transition"
            title="Última página"
            aria-label="Última página"
          >
            <ChevronsRight className="w-3.5 h-3.5" />
          </button>
        </div>
      </div>
    </div>
  );
};
