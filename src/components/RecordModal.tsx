import React, { useState, useEffect, useMemo, useDeferredValue } from 'react';
import { tryProxyFetch } from '../utils/apiClient';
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
import { readCatalogCache } from '../utils/smartCache';
import { doc, setDoc, deleteDoc, updateDoc, increment, serverTimestamp, getDoc } from 'firebase/firestore';

interface RecordModalProps {
  show: boolean;
  onClose: () => void;
  products: DataRow[];
  clients: DataRow[];
  currentUser: { uid: string; email?: string } | null;
  initialCategory?: RecordCategory;
  initialEditRow?: DataRow | null;
  onSaveRecord: (savedRow: DataRow, category: RecordCategory, isEditing: boolean) => void;
  onDeleteRecord: (docId: string, category: RecordCategory) => void;
  onToast: (msg: string) => void;
  showAppLoader: (title: string, text: string) => void;
  hideAppLoader: () => void;
}

function formatCepInput(value: string): string {
  const digits = String(value || '').replace(/\D/g, '').slice(0, 8);
  if (digits.length <= 5) return digits;
  return `${digits.slice(0, 5)}-${digits.slice(5)}`;
}

export const RecordModal: React.FC<RecordModalProps> = ({
  show,
  onClose,
  products,
  clients,
  currentUser,
  initialCategory,
  initialEditRow,
  onSaveRecord,
  onDeleteRecord,
  onToast,
  showAppLoader,
  hideAppLoader
}) => {
  const [recordCat, setRecordCat] = useState<RecordCategory>('produtos');
  const [editingDocId, setEditingDocId] = useState<string | null>(null);
  const [editingOriginal, setEditingOriginal] = useState<DataRow | null>(null);
  const [lookupQuery, setLookupQuery] = useState('');
  const deferredQuery = useDeferredValue(lookupQuery);
  const [formData, setFormData] = useState<Record<string, string>>({});
  const [notice, setNotice] = useState<{ text: string; type: 'ok' | 'err' } | null>(null);
  const [saving, setSaving] = useState(false);
  const [lookingUpCep, setLookingUpCep] = useState(false);

  // Initialize or reset form on open
  useEffect(() => {
    if (!show) return;
    if (initialEditRow) {
      const targetCat: RecordCategory = initialCategory || initialEditRow._category || 'clientes';
      setRecordCat(targetCat);
      setEditingDocId(initialEditRow._docId || '');
      setEditingOriginal(initialEditRow);
      const newForm: Record<string, string> = {};
      fields[targetCat].forEach(f => {
        const val = rowValue(initialEditRow, f);
        newForm[f] = f === 'CEP' ? formatCepInput(val) : val;
      });
      setFormData(newForm);
      setLookupQuery(
        rowValue(initialEditRow, 'Código') ||
          rowValue(initialEditRow, 'CNPJ') ||
          rowName(initialEditRow, targetCat)
      );
      setNotice({
        text: 'Cliente carregado para edição. Informe ou ajuste o CEP e salve as alterações.',
        type: 'ok'
      });
    } else {
      if (initialCategory) setRecordCat(initialCategory);
      resetForm();
    }
  }, [show, initialEditRow, initialCategory]);

  // Pre-build lightweight search index once when modal opens or dataset/category changes
  const indexedRows = useMemo(() => {
    if (!show) return [];
    const currentRows = recordCat === 'produtos' ? products : clients;
    const isClient = recordCat === 'clientes';
    return currentRows.map(row => {
      const code = rowValue(row, 'Código');
      const name = rowName(row, recordCat);
      const cnpj = isClient ? rowValue(row, 'CNPJ') : '';
      const alt = isClient ? rowValue(row, 'Nome Fantasia') : rowValue(row, 'Código de Barras');
      const phone = rowValue(row, 'Telefone');
      const cep = isClient ? rowValue(row, 'CEP') : '';
      const extra = isClient
        ? cnpj || alt
        : alt || rowValue(row, 'Preço');
      const codeCompact = compact(code);
      const codeStripped = codeCompact.replace(/^0+(?=\d)/, '');

      // Lightweight fallback over all non-internal values so unexpected column names still match
      const allCompact = compact(
        Object.entries(row)
          .filter(([k]) => !k.startsWith('_'))
          .map(([, v]) => String(v ?? ''))
          .join(' ')
      );

      return {
        row,
        code,
        name,
        extra,
        cepMeta: cep,
        codeNorm: norm(code),
        codeCompact,
        codeStripped,
        cnpjCompact: compact(cnpj),
        nameNorm: norm(name),
        altNorm: norm(alt),
        altCompact: compact(alt),
        phoneCompact: compact(phone),
        cepCompact: compact(cep),
        allCompact
      };
    });
  }, [show, recordCat, products, clients]);

  // Instant lookup against pre-indexed rows (zero heavy regex/NFD work per keystroke)
  const lookupResults = useMemo(() => {
    const q = deferredQuery.trim();
    if (!show || !q) return [];
    const nq = norm(q);
    const cq = compact(q);
    const cqStripped = /^\d+$/.test(cq) ? cq.replace(/^0+(?=\d)/, '') : '';
    if (!nq && !cq) return [];

    const scored: { item: (typeof indexedRows)[number]; score: number }[] = [];
    for (let i = 0; i < indexedRows.length; i++) {
      const it = indexedRows[i];
      let best = 0;

      // 1. Code (exact, leading-zero-insensitive, prefix, substring)
      if (it.codeCompact) {
        if (it.codeNorm === nq || it.codeCompact === cq) best = 130;
        else if (cqStripped && it.codeStripped === cqStripped) best = 128;
        else if (it.codeNorm.startsWith(nq) || it.codeCompact.startsWith(cq)) best = Math.max(best, 112);
        else if (cqStripped && it.codeStripped.startsWith(cqStripped)) best = Math.max(best, 108);
        else if (it.codeNorm.includes(nq) || it.codeCompact.includes(cq)) best = Math.max(best, 94);
      }

      // 2. CNPJ / CPF
      if (best < 125 && it.cnpjCompact && cq) {
        if (it.cnpjCompact === cq) best = 125;
        else if (it.cnpjCompact.startsWith(cq)) best = Math.max(best, 108);
        else if (it.cnpjCompact.includes(cq)) best = Math.max(best, 88);
      }

      // 3. Name / Razão Social / Descrição
      if (best < 105 && it.nameNorm) {
        if (it.nameNorm === nq) best = Math.max(best, 105);
        else if (it.nameNorm.startsWith(nq)) best = Math.max(best, 92);
        else if (it.nameNorm.includes(nq)) best = Math.max(best, 76);
      }

      // 4. Nome Fantasia / Código de Barras
      if (best < 96 && it.altNorm) {
        if (it.altNorm === nq || (cq && it.altCompact === cq)) best = Math.max(best, 96);
        else if (it.altNorm.startsWith(nq) || (cq && it.altCompact.startsWith(cq))) best = Math.max(best, 84);
        else if (it.altNorm.includes(nq) || (cq && it.altCompact.includes(cq))) best = Math.max(best, 68);
      }

      // 5. Phone / CEP
      if (best < 72 && cq) {
        if (it.phoneCompact && it.phoneCompact.includes(cq)) best = Math.max(best, 70);
        if (it.cepCompact && it.cepCompact.includes(cq)) best = Math.max(best, 66);
      }

      // 6. Fallback across any other spreadsheet column (e.g., unusual code column header)
      if (best === 0 && cq && it.allCompact.includes(cq)) {
        best = 45;
      }

      if (best > 0) {
        scored.push({ item: it, score: best });
      }
    }

    scored.sort((a, b) => b.score - a.score);
    return scored.slice(0, 8);
  }, [show, deferredQuery, indexedRows]);

  if (!show) return null;

  const resetForm = () => {
    setEditingDocId(null);
    setEditingOriginal(null);
    setFormData({});
    setLookupQuery('');
    setNotice(null);
  };

  const handleSwitchCategory = (cat: RecordCategory) => {
    setRecordCat(cat);
    resetForm();
  };

  const handleFieldChange = (field: string, val: string) => {
    const nextVal = field === 'CEP' ? formatCepInput(val) : val;
    setFormData(prev => ({ ...prev, [field]: nextVal }));
  };

  const handleLookupCep = async () => {
    const digits = String(formData['CEP'] || '').replace(/\D/g, '');
    if (digits.length !== 8) {
      setNotice({ text: 'Informe um CEP válido com 8 dígitos para buscar o endereço.', type: 'err' });
      return;
    }
    setLookingUpCep(true);
    setNotice(null);
    try {
      let data: any = null;
      const viaCepRes = await tryProxyFetch(`/api/viacep/${digits}`);
      if (viaCepRes?.ok) {
        const json = await viaCepRes.json();
        if (json && !json.erro) {
          data = {
            logradouro: json.logradouro || '',
            bairro: json.bairro || '',
            localidade: json.localidade || '',
            uf: json.uf || ''
          };
        }
      }
      if (!data) {
        const brRes = await tryProxyFetch(`/api/brasilapi/cep/${digits}`);
        if (brRes?.ok) {
          const json = await brRes.json();
          if (json && !json.errors) {
            data = {
              logradouro: json.street || '',
              bairro: json.neighborhood || '',
              localidade: json.city || '',
              uf: json.state || ''
            };
          }
        }
      }
      if (!data) {
        setNotice({ text: 'CEP não encontrado nas bases públicas. Você pode preencher os campos manualmente.', type: 'err' });
        return;
      }
      setFormData(prev => ({
        ...prev,
        CEP: formatCepInput(digits),
        Endereço: prev['Endereço']?.trim() ? prev['Endereço'] : data.logradouro,
        Bairro: prev['Bairro']?.trim() ? prev['Bairro'] : data.bairro,
        Cidade: prev['Cidade']?.trim() ? prev['Cidade'] : data.localidade,
        UF: prev['UF']?.trim() ? prev['UF'] : data.uf
      }));
      setNotice({
        text: `CEP localizado: ${[data.logradouro, data.bairro, data.localidade, data.uf].filter(Boolean).join(', ')}. Campos vazios foram preenchidos.`,
        type: 'ok'
      });
    } catch {
      setNotice({ text: 'Não foi possível consultar o CEP agora. Continue preenchendo manualmente.', type: 'err' });
    } finally {
      setLookingUpCep(false);
    }
  };

  const handleAutoCode = () => {
    const prefix = recordCat === 'produtos' ? 'PRD-' : 'CLI-';
    const code = prefix + Math.floor(1000 + Math.random() * 90000);
    handleFieldChange('Código', code);
  };

  const handleStartEdit = (row: DataRow) => {
    setEditingDocId(row._docId || '');
    setEditingOriginal(row);
    const newForm: Record<string, string> = {};
    const catFields = fields[recordCat];
    catFields.forEach(f => {
      const val = rowValue(row, f);
      newForm[f] = f === 'CEP' ? formatCepInput(val) : val;
    });
    setFormData(newForm);
    setLookupQuery(rowValue(row, 'Código') || rowValue(row, 'CNPJ') || rowName(row, recordCat));
    setNotice({
      text: 'Cadastro existente carregado. Altere os campos desejados e salve as alterações.',
      type: 'ok'
    });
  };

  const handleDelete = async (docId: string, row: DataRow) => {
    const name = rowName(row, recordCat);
    const code = rowValue(row, 'Código');
    const label = recordCat === 'produtos' ? 'produto' : 'cliente';
    const detail = code ? `Código: ${code} — ${name}` : name;

    if (!window.confirm(`Excluir este ${label}?\n\n${detail}\n\nEsta ação não pode ser desfeita.`)) {
      return;
    }

    showAppLoader('Excluindo cadastro', 'Removendo o registro e atualizando a pesquisa...');
    try {
      const coll = recordCat === 'produtos' ? 'syncedProducts' : 'syncedClients';
      // Attempt remote delete
      try {
        await deleteDoc(doc(db, coll, String(docId)));
        const metaRef = doc(db, 'spreadsheetSyncMetadata', recordCat);
        await updateDoc(metaRef, {
          totalRows: increment(-1),
          lastUpdatedAt: serverTimestamp()
        }).catch(() => undefined);
      } catch (err) {
        console.warn('Firestore remote delete notice (fallback to local):', err);
      }

      onDeleteRecord(docId, recordCat);
      setLookupQuery('');
      if (editingDocId === docId) {
        resetForm();
      }
      onToast('Cadastro excluído com sucesso.');
    } catch (e: any) {
      console.error(e);
      onToast('Não foi possível excluir: ' + (e.message || e.code || 'erro'));
    } finally {
      hideAppLoader();
    }
  };

  const handleSave = async () => {
    const hasValues = Object.values(formData).some(v => v && v.trim());
    if (!hasValues) {
      setNotice({ text: 'Preencha pelo menos um campo principal.', type: 'err' });
      return;
    }

    const currentRows = recordCat === 'produtos' ? products : clients;
    const duplicate = checkDuplicate(formData, recordCat, currentRows, editingDocId);
    if (duplicate) {
      const catName = recordCat === 'produtos' ? 'produto' : 'cliente';
      const msg = `Já existe outro ${catName} com o mesmo ${duplicate.label}. Deseja continuar mesmo assim?`;
      if (!window.confirm(msg)) {
        return;
      }
    }

    setSaving(true);
    const isEditing = Boolean(editingDocId);
    showAppLoader(
      isEditing ? 'Atualizando cadastro' : 'Salvando cadastro',
      isEditing ? 'Gravando as alterações e atualizando a pesquisa...' : 'Gravando o cadastro e atualizando a pesquisa...'
    );

    try {
      const coll = recordCat === 'produtos' ? 'syncedProducts' : 'syncedClients';
      let docId = editingDocId;
      let finalData: Record<string, any> = {};

      if (isEditing) {
        const now: Record<string, any> = Object.fromEntries(
          Object.entries(editingOriginal || {}).filter(([k]) => !k.startsWith('_'))
        );
        const usedKeys = new Set<string>();
        Object.entries(formData).forEach(([k, v]) => {
          const candidateKey = findExistingKey(now, k);
          const targetKey = usedKeys.has(candidateKey) ? k : candidateKey;
          usedKeys.add(targetKey);
          now[targetKey] = String(v ?? '').trim();
        });
        finalData = now;
        const tokens = generateSearchTokens(now);

        try {
          await setDoc(
            doc(db, coll, String(editingDocId)),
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

        onToast('Cadastro atualizado com sucesso.');
      } else {
        const clean: Record<string, any> = {};
        Object.entries(formData).forEach(([k, v]) => {
          clean[k] = String(v ?? '').trim();
        });
        finalData = clean;
        const tokens = generateSearchTokens(clean);
        const ts = Date.now();
        docId = `default_${recordCat}_manual_${ts}_${Math.random().toString(36).slice(2, 7)}`;

        try {
          await setDoc(doc(db, coll, docId), {
            docId,
            spreadsheetId: 'manual_cadastro',
            sheetTitle: recordCat === 'produtos' ? 'Produtos' : 'Clientes',
            groupName: 'default',
            category: recordCat,
            rowNumber: ts,
            data: clean,
            searchTokens: tokens,
            syncedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
            syncedByUid: currentUser?.uid || 'anonymous',
            syncedByEmail: currentUser?.email || 'user@app.com'
          });

          const mref = doc(db, 'spreadsheetSyncMetadata', recordCat);
          const cachedCat = await readCatalogCache(recordCat);
          let old: string[] = cachedCat?.headers || [];
          if (old.length === 0) {
            const ms = await getDoc(mref);
            old = ms.exists() && Array.isArray(ms.data()?.headers) ? ms.data()?.headers : [];
          }
          await setDoc(
            mref,
            {
              category: recordCat,
              spreadsheetId: 'manual_cadastro',
              sheetTitle: recordCat === 'produtos' ? 'Produtos' : 'Clientes',
              headers: Array.from(new Set([...old, ...Object.keys(clean)])),
              totalRows: increment(1),
              lastSyncedAt: serverTimestamp(),
              syncedByUid: currentUser?.uid || 'anonymous',
              syncedByEmail: currentUser?.email || 'user@app.com',
              sourceType: 'excel_file',
              sourceName: 'Cadastro Manual',
              status: 'synced',
              groupName: 'default'
            },
            { merge: true }
          );
        } catch (err) {
          console.warn('Firestore write notice (using local store):', err);
        }

        onToast('Cadastro salvo com sucesso.');
      }

      const localRow: DataRow = {
        ...finalData,
        _docId: docId || '',
        _sheetTitle: recordCat === 'produtos' ? 'Produtos' : 'Clientes',
        _category: recordCat,
        _groupName: 'default'
      };

      onSaveRecord(localRow, recordCat, isEditing);
      resetForm();
      onClose();
    } catch (e: any) {
      console.error(e);
      setNotice({ text: 'Erro ao salvar: ' + (e.message || e.code || e), type: 'err' });
    } finally {
      setSaving(false);
      hideAppLoader();
    }
  };

  return (
    <div id="recordModal" className="modal">
      <div className="modal-card">
        <div className="modal-head">
          <b>Cadastro Manual</b>
          <button id="closeRecordModal" className="close" onClick={onClose} type="button">
            Fechar
          </button>
        </div>

        <div className="record-tabs">
          <button
            type="button"
            className={`record-tab ${recordCat === 'produtos' ? 'active' : ''}`}
            data-record-cat="produtos"
            onClick={() => handleSwitchCategory('produtos')}
          >
            📦 Produto
          </button>
          <button
            type="button"
            className={`record-tab ${recordCat === 'clientes' ? 'active' : ''}`}
            data-record-cat="clientes"
            onClick={() => handleSwitchCategory('clientes')}
          >
            👥 Cliente
          </button>
        </div>

        <div className="form-tools">
          <button id="autoCodeBtn" className="secondary" type="button" onClick={handleAutoCode}>
            Gerar código
          </button>
          <button id="resetRecordBtn" className="secondary" type="button" onClick={resetForm}>
            Limpar formulário
          </button>
          <span id="recordMode" className="text-[11px] text-slate-500 dark:text-slate-400">
            {editingDocId ? (
              <>
                Editando cadastro existente <span className="mode-badge">Edição</span>
              </>
            ) : (
              'Novo cadastro'
            )}
          </span>
        </div>

        <div className="lookup-panel">
          <label className="lookup-label">Localizar cadastro existente para editar</label>
          <div className="lookup-row">
            <input
              id="recordLookup"
              type="search"
              placeholder="Digite código, CNPJ ou nome..."
              autoComplete="off"
              value={lookupQuery}
              onChange={e => setLookupQuery(e.target.value)}
            />
          </div>
          <div id="lookupResult" className="lookup-result">
            {deferredQuery.trim() && lookupResults.length === 0 && (
              <div className="text-[11px] text-slate-500 dark:text-slate-400">
                Nenhum cadastro encontrado. Você pode criar um novo registro.
              </div>
            )}
            {lookupResults.map(({ item }) => {
              const { row, code, name, extra, cepMeta } = item;
              return (
                <div key={row._docId} className="lookup-item">
                  <div className="lookup-item-main">
                    <div className="lookup-item-name">{name}</div>
                    <div className="lookup-item-meta">
                      {code ? `Código: ${code} · ` : ''}
                      {extra || 'Cadastro existente'}
                      {recordCat === 'clientes' && (cepMeta ? ` · CEP: ${formatCepInput(cepMeta)}` : ' · Sem CEP')}
                    </div>
                  </div>
                  <div className="lookup-actions" style={{ display: 'flex', gap: '6px' }}>
                    <button
                      type="button"
                      className="edit-btn"
                      onClick={() => handleStartEdit(row)}
                    >
                      ✎ Editar dados
                    </button>
                    <button
                      type="button"
                      className="delete-btn"
                      title="Excluir cadastro"
                      aria-label="Excluir cadastro"
                      onClick={e => {
                        e.stopPropagation();
                        handleDelete(row._docId || '', row);
                      }}
                    >
                      🗑
                    </button>
                  </div>
                </div>
              );
            })}
          </div>
        </div>

        {notice && (
          <div id="recordNotice">
            <div className={`notice ${notice.type}`}>{notice.text}</div>
          </div>
        )}

        <div id="recordForm" className="form-grid">
          {fields[recordCat].map(fieldName => {
            const isFull =
              recordCat === 'clientes' &&
              ['Endereço', 'Limite de Crédito'].includes(fieldName);

            if (recordCat === 'clientes' && fieldName === 'CEP') {
              return (
                <div key={fieldName} className="form-field">
                  <label>CEP (manual ou busca automática)</label>
                  <div className="flex gap-2">
                    <input
                      data-field="CEP"
                      inputMode="numeric"
                      maxLength={9}
                      placeholder="00000-000"
                      className="flex-1 min-w-0"
                      value={formData['CEP'] || ''}
                      onChange={e => handleFieldChange('CEP', e.target.value)}
                    />
                    <button
                      type="button"
                      className="secondary shrink-0 whitespace-nowrap"
                      style={{ height: '40px' }}
                      onClick={handleLookupCep}
                      disabled={lookingUpCep}
                      title="Consultar endereço pelo CEP e preencher campos vazios"
                    >
                      {lookingUpCep ? 'Buscando...' : 'Buscar CEP'}
                    </button>
                  </div>
                </div>
              );
            }

            return (
              <div
                key={fieldName}
                className={`form-field ${isFull ? 'full' : ''}`}
              >
                <label>{fieldName}</label>
                <input
                  data-field={fieldName}
                  placeholder={fieldName}
                  value={formData[fieldName] || ''}
                  onChange={e => handleFieldChange(fieldName, e.target.value)}
                />
              </div>
            );
          })}
        </div>

        <div className="modal-foot">
          <button id="cancelRecord" className="cancel" onClick={onClose} type="button">
            Cancelar
          </button>
          <button
            id="saveRecordBtn"
            className="primary"
            onClick={handleSave}
            disabled={saving}
            type="button"
          >
            {saving
              ? editingDocId
                ? 'Salvando alterações...'
                : 'Salvando...'
              : editingDocId
              ? 'Salvar alterações'
              : 'Salvar e Indexar'}
          </button>
        </div>
      </div>
    </div>
  );
};
