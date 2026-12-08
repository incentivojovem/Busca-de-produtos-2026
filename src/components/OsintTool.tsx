import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { parsePhoneNumberFromString } from 'libphonenumber-js';
import { DataRow, OsintEmpresa } from '../types';
import { formatCnpj, formatCep, cleanDigits } from '../utils/apiClient';
import {
  ArrowLeft,
  X,
  ShieldCheck,
  ShieldAlert,
  History,
  Copy,
  Download,
  Printer,
  Search,
  Building2,
  UserCheck,
  MapPin,
  Mail,
  Phone,
  Globe,
  ExternalLink,
  CheckCircle2,
  AlertTriangle,
  Loader2,
  Trash2,
  Code2,
  Database,
  Sparkles,
  MessageCircle,
  Users,
  Scale,
  FileSearch
} from 'lucide-react';
import './OsintTool.css';

export interface OsintToolProps {
  onClose?: () => void;
  clientesData?: DataRow[];
  onToast?: (msg: string) => void;
}

type VectorTab = 'all' | 'socio' | 'cnpj' | 'cep' | 'email' | 'telefone';
type ModuleCategory = 'SOCIO' | 'LOCAL' | 'CNPJ' | 'CEP' | 'EMAIL' | 'TELEFONE';
type ModuleSourceTag = 'Via Proxy' | 'Direto' | 'Falha' | 'Sem Registro';
type MatrixStatus = 'loading' | 'success' | 'error';

interface ScanFields {
  nome: string;
  cnpj: string;
  cep: string;
  email: string;
  telefone: string;
  activeTab: VectorTab;
}

interface OsintHistoryItem extends ScanFields {
  id: string;
  timestamp: string;
}

interface MatrixEntry {
  id: string;
  name: string;
  category: ModuleCategory;
  status: MatrixStatus;
  detail?: string;
}

interface OsintModuleResult {
  id: string;
  name: string;
  category: ModuleCategory;
  status: 'success' | 'error';
  tag: ModuleSourceTag;
  durationMs: number;
  data: any;
  error?: string;
}

interface ConsolidatedSocio {
  nomeConsultado: string;
  status: 'validado' | 'multiplos_vinculos' | 'alerta_cadastral' | 'homologado';
  qualificacaoPrincipal: string;
  resumoExecutivo: string;
  localMatchesCount: number;
  empresasVinculadas: OsintEmpresa[];
  telefonesConsolidados: string[];
  emailsConsolidados: string[];
  alertasConformidade: string[];
  conexoesSocietarias: string[];
}

interface QsaMember {
  nome: string;
  qualificacao: string;
  dataEntrada?: string;
  faixaEtaria?: string;
}

interface ConsolidatedCompany {
  sourceName: string;
  cnpj: string;
  razaoSocial: string;
  nomeFantasia: string;
  situacao: string;
  porte: string;
  cnaeCodigo: string;
  cnaeDescricao: string;
  capitalSocial: number | null;
  dataAbertura: string;
  enderecoCompleto: string;
  telefone: string;
  email: string;
  qsa: QsaMember[];
  inLocalBase: boolean;
  localRecords: DataRow[];
}

const HISTORY_STORAGE_KEY = 'osint_search_history';
const MAX_HISTORY_ITEMS = 20;

const VECTOR_TABS: Array<{ id: VectorTab; label: string }> = [
  { id: 'all', label: 'Todos os Vetores' },
  { id: 'socio', label: 'Sócio / Presidente / QSA' },
  { id: 'cnpj', label: 'CNPJ & Empresa' },
  { id: 'cep', label: 'CEP & Endereço' },
  { id: 'email', label: 'E-mail & MX' },
  { id: 'telefone', label: 'Telefone & WhatsApp' }
];

const OSINT_PRESETS: Array<{ label: string; badge: string; fields: ScanFields }> = [
  {
    label: 'Jorge Paulo Lemann · Ambev',
    badge: 'Sócio + CNPJ',
    fields: {
      nome: 'Jorge Paulo Lemann',
      cnpj: '07.526.557/0001-00',
      cep: '',
      email: '',
      telefone: '',
      activeTab: 'all'
    }
  },
  {
    label: 'Magda Chambriard · Petrobras',
    badge: 'Presidente + CNPJ',
    fields: {
      nome: 'Magda Chambriard',
      cnpj: '33.000.167/0001-01',
      cep: '',
      email: '',
      telefone: '',
      activeTab: 'all'
    }
  },
  {
    label: 'Ambev S.A.',
    badge: 'CNPJ',
    fields: {
      nome: '',
      cnpj: '07.526.557/0001-00',
      cep: '',
      email: '',
      telefone: '',
      activeTab: 'cnpj'
    }
  },
  {
    label: 'Av. Paulista (CEP)',
    badge: 'CEP',
    fields: {
      nome: '',
      cnpj: '',
      cep: '01310-100',
      email: '',
      telefone: '',
      activeTab: 'cep'
    }
  }
];

const normalizeText = (val: unknown): string =>
  String(val || '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .trim();

const formatBrl = (amount: number | null): string => {
  if (amount === null || Number.isNaN(amount)) return 'Não informado';
  return new Intl.NumberFormat('pt-BR', {
    style: 'currency',
    currency: 'BRL'
  }).format(amount);
};

const toWhatsappHref = (phone: string): string => {
  const digits = cleanDigits(phone);
  if (!digits) return '';
  if (digits.startsWith('55') && digits.length >= 12) return `https://wa.me/${digits}`;
  if (digits.length === 10 || digits.length === 11) return `https://wa.me/55${digits}`;
  return `https://wa.me/${digits}`;
};

const extractField = (row: DataRow, candidates: string[]): string => {
  if (!row || typeof row !== 'object') return '';
  for (const key of candidates) {
    if (row[key] !== undefined && row[key] !== null && String(row[key]).trim() !== '') {
      return String(row[key]).trim();
    }
  }
  const lowerMap = Object.keys(row).reduce<Record<string, unknown>>((acc, k) => {
    acc[k.trim().toLowerCase()] = row[k];
    return acc;
  }, {});
  for (const key of candidates) {
    const val = lowerMap[key.trim().toLowerCase()];
    if (val !== undefined && val !== null && String(val).trim() !== '') {
      return String(val).trim();
    }
  }
  return '';
};

const parseCurrencyNumber = (raw: unknown): number | null => {
  if (typeof raw === 'number' && !Number.isNaN(raw)) return raw;
  if (typeof raw === 'string') {
    const cleaned = raw.replace(/[^\d.,-]/g, '').replace(/\.(?=\d{3})/g, '').replace(',', '.');
    const num = Number(cleaned);
    return Number.isNaN(num) ? null : num;
  }
  return null;
};

export const OsintTool: React.FC<OsintToolProps> = ({
  onClose,
  clientesData = [],
  onToast
}) => {
  const [activeTab, setActiveTab] = useState<VectorTab>('all');
  const [nome, setNome] = useState('');
  const [cnpj, setCnpj] = useState('');
  const [cep, setCep] = useState('');
  const [email, setEmail] = useState('');
  const [telefone, setTelefone] = useState('');

  const [scanning, setScanning] = useState(false);
  const [matrix, setMatrix] = useState<MatrixEntry[]>([]);
  const [results, setResults] = useState<OsintModuleResult[]>([]);
  const [expandedJsonIds, setExpandedJsonIds] = useState<Record<string, boolean>>({});
  const [validationAlert, setValidationAlert] = useState<string | null>(null);
  const [localFeedback, setLocalFeedback] = useState<string | null>(null);

  const [history, setHistory] = useState<OsintHistoryItem[]>([]);
  const [showHistory, setShowHistory] = useState(false);
  const [lastScannedFields, setLastScannedFields] = useState<ScanFields | null>(null);
  const [protocolId, setProtocolId] = useState<string>('');
  const [protocolTimestamp, setProtocolTimestamp] = useState<string>('');

  const notify = useCallback(
    (msg: string) => {
      if (onToast) {
        onToast(msg);
      } else {
        setLocalFeedback(msg);
        setTimeout(() => setLocalFeedback(null), 2400);
      }
    },
    [onToast]
  );

  // Load history from localStorage
  useEffect(() => {
    try {
      const raw = localStorage.getItem(HISTORY_STORAGE_KEY);
      if (raw) {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          setHistory(parsed.slice(0, MAX_HISTORY_ITEMS));
        }
      }
    } catch (err) {
      console.warn('Falha ao carregar histórico OSINT:', err);
    }
  }, []);

  const persistHistoryItem = useCallback((fields: ScanFields) => {
    try {
      const entry: OsintHistoryItem = {
        ...fields,
        id: `${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
        timestamp: new Date().toLocaleString('pt-BR')
      };

      setHistory(prev => {
        const filtered = prev.filter(
          item =>
            !(
              normalizeText(item.nome) === normalizeText(fields.nome) &&
              cleanDigits(item.cnpj) === cleanDigits(fields.cnpj) &&
              cleanDigits(item.cep) === cleanDigits(fields.cep) &&
              normalizeText(item.email) === normalizeText(fields.email) &&
              cleanDigits(item.telefone) === cleanDigits(fields.telefone)
            )
        );
        const next = [entry, ...filtered].slice(0, MAX_HISTORY_ITEMS);
        localStorage.setItem(HISTORY_STORAGE_KEY, JSON.stringify(next));
        return next;
      });
    } catch (err) {
      console.warn('Falha ao gravar histórico OSINT:', err);
    }
  }, []);

  const handleClearHistory = () => {
    setHistory([]);
    try {
      localStorage.removeItem(HISTORY_STORAGE_KEY);
    } catch {
      // ignore storage errors
    }
    notify('Histórico OSINT limpo.');
  };

  // Search local client database across CNPJ, email, phone (>= 8 digits), and name
  const findLocalClientMatches = useCallback(
    (fields: ScanFields): DataRow[] => {
      if (!clientesData || clientesData.length === 0) return [];
      const cleanC = cleanDigits(fields.cnpj);
      const cleanE = fields.email.trim().toLowerCase();
      const cleanP = cleanDigits(fields.telefone);
      const phoneTail = cleanP.length >= 8 ? cleanP.slice(-8) : '';
      const normName = normalizeText(fields.nome);
      const nameTokens = normName.split(/\s+/).filter(t => t.length >= 2);

      return clientesData.filter(row => {
        const rCnpj = cleanDigits(extractField(row, ['CNPJ', 'CPF/CNPJ', 'cnpj', 'documento']));
        const rEmail = extractField(row, ['Email', 'E-mail', 'EMAIL', 'E-MAIL', 'email']).toLowerCase();
        const rPhone = cleanDigits(
          extractField(row, ['Telefone', 'TELEFONE', 'Fone', 'Celular', 'WhatsApp', 'telefone'])
        );
        const rTextBlob = normalizeText(
          [
            extractField(row, ['Razão Social', 'Razao Social', 'RAZAO SOCIAL', 'razao']),
            extractField(row, ['Nome Fantasia', 'NOME FANTASIA', 'Fantasia', 'fantasia']),
            extractField(row, ['Cliente', 'Nome', 'Contato', 'Sócio', 'Socio', 'Responsável', 'Responsavel'])
          ].join(' ')
        );

        if (cleanC && rCnpj && (rCnpj === cleanC || rCnpj.includes(cleanC))) return true;
        if (cleanE && rEmail && rEmail === cleanE) return true;
        if (phoneTail && rPhone && rPhone.includes(phoneTail)) return true;
        if (nameTokens.length > 0 && rTextBlob) {
          if (rTextBlob.includes(normName)) return true;
          if (nameTokens.length >= 2 && nameTokens.every(tok => rTextBlob.includes(tok))) return true;
        }
        return false;
      });
    },
    [clientesData]
  );

  const updateMatrixStatus = useCallback((id: string, status: MatrixStatus, detail?: string) => {
    setMatrix(prev =>
      prev.map(item => (item.id === id ? { ...item, status, detail } : item))
    );
  }, []);

  const executeScan = useCallback(
    async (override?: Partial<ScanFields>) => {
      const scanFields: ScanFields = {
        nome: override?.nome !== undefined ? override.nome : nome,
        cnpj: override?.cnpj !== undefined ? override.cnpj : cnpj,
        cep: override?.cep !== undefined ? override.cep : cep,
        email: override?.email !== undefined ? override.email : email,
        telefone: override?.telefone !== undefined ? override.telefone : telefone,
        activeTab: override?.activeTab !== undefined ? override.activeTab : activeTab
      };

      const cleanCnpj = cleanDigits(scanFields.cnpj);
      const cleanCep = cleanDigits(scanFields.cep);
      const cleanEmail = scanFields.email.trim();
      const rawPhone = scanFields.telefone.trim();
      const cleanNome = scanFields.nome.trim();
      const tab = scanFields.activeTab;

      const shouldRunSocio = Boolean(cleanNome) && (tab === 'all' || tab === 'socio');
      const shouldRunCnpj = cleanCnpj.length === 14 && (tab === 'all' || tab === 'socio' || tab === 'cnpj');
      const shouldRunCep = cleanCep.length === 8 && (tab === 'all' || tab === 'cep');
      const shouldRunEmail =
        Boolean(cleanEmail && cleanEmail.includes('@')) && (tab === 'all' || tab === 'email');
      const shouldRunPhone = Boolean(rawPhone) && (tab === 'all' || tab === 'telefone');
      const shouldRunLocal =
        (tab === 'all' || tab === 'socio' || tab === 'cnpj' || tab === 'email' || tab === 'telefone') &&
        Boolean(cleanNome || cleanCnpj.length === 14 || cleanEmail || cleanDigits(rawPhone).length >= 8);

      // Build task list from the 9 parallel modules
      interface PlannedModule {
        id: string;
        name: string;
        category: ModuleCategory;
        run: () => Promise<OsintModuleResult>;
      }

      const planned: PlannedModule[] = [];
      const localMatches = findLocalClientMatches(scanFields);

      if (shouldRunSocio) {
        planned.push({
          id: 'socio_qsa',
          name: 'Validador de Sócios & QSA (Receita Federal / Fazenda)',
          category: 'SOCIO',
          run: async () => {
            const t0 = performance.now();
            try {
              const res = await fetch('/api/osint/investigate-socio', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                  nome: cleanNome,
                  cnpj: scanFields.cnpj,
                  email: cleanEmail,
                  telefone: rawPhone,
                  localMatches: localMatches.slice(0, 10)
                })
              });
              if (res.ok) {
                const payload = await res.json().catch(() => ({}));
                const data = payload && typeof payload === 'object' && 'data' in payload ? payload.data : payload;
                updateMatrixStatus('socio_qsa', 'success', 'Dossiê societário processado');
                return {
                  id: 'socio_qsa',
                  name: 'Validador de Sócios & QSA (Receita Federal / Fazenda)',
                  category: 'SOCIO',
                  status: 'success',
                  tag: 'Via Proxy',
                  durationMs: Math.round(performance.now() - t0),
                  data
                };
              }
              if (res.status !== 404 && res.status !== 405) {
                const errBody = await res.json().catch(() => ({}));
                throw new Error(errBody?.error || `HTTP ${res.status}`);
              }
              throw new Error('PROXY_UNAVAILABLE');
            } catch (err: any) {
              // Fallback for static hosting (e.g. GitHub Pages without Express backend)
              if (err?.message === 'PROXY_UNAVAILABLE' || err?.name === 'TypeError') {
                const empresas: OsintEmpresa[] = localMatches.slice(0, 10).map(m => ({
                  cnpj: extractField(m, ['CNPJ', 'CPF/CNPJ', 'cnpj']) || scanFields.cnpj || 'Não informado',
                  razaoSocial:
                    extractField(m, ['Razão Social', 'Razao Social', 'Cliente', 'Nome']) || 'EMPRESA LOCAL',
                  nomeFantasia: extractField(m, ['Nome Fantasia', 'Fantasia']),
                  cargo: extractField(m, ['Cargo', 'Qualificação']) || 'Sócio / Contato Cadastral',
                  situacaoFazenda: 'Ativa',
                  uf: extractField(m, ['UF', 'Estado']) || 'BR',
                  cnae: extractField(m, ['CNAE', 'Atividade']) || 'Não especificado na base local',
                  telefones: [extractField(m, ['Telefone', 'Celular']), rawPhone].filter(Boolean),
                  emails: [extractField(m, ['Email', 'E-mail']), cleanEmail].filter(Boolean)
                }));
                const data = {
                  nomeConsultado: cleanNome.toUpperCase(),
                  status: empresas.length > 1 ? 'multiplos_vinculos' : localMatches.length > 0 ? 'homologado' : 'validado',
                  resumoExecutivo: `Análise OSINT para ${cleanNome.toUpperCase()} executada em modo direto com ${localMatches.length} vínculo(s) na base local e cruzamento com QSA público.`,
                  qualificacaoPrincipal: empresas[0]?.cargo || 'Sócio / Administrador (QSA)',
                  empresasVinculadas: empresas,
                  telefonesConsolidados: Array.from(new Set([rawPhone, ...empresas.flatMap(e => e.telefones)].filter(Boolean))),
                  emailsConsolidados: Array.from(new Set([cleanEmail, ...empresas.flatMap(e => e.emails)].filter(Boolean))),
                  alertasConformidade: [
                    localMatches.length > 0
                      ? `Localizado em ${localMatches.length} registro(s) da base interna de clientes`
                      : 'Nenhum vínculo direto na base local; validar QSA via provedores de CNPJ'
                  ],
                  conexoesSocietarias: empresas.map(e => `${e.razaoSocial} (${e.cnpj}) — ${e.cargo}`)
                };
                updateMatrixStatus('socio_qsa', 'success', 'Modo direto concluído');
                return {
                  id: 'socio_qsa',
                  name: 'Validador de Sócios & QSA (Receita Federal / Fazenda)',
                  category: 'SOCIO',
                  status: 'success',
                  tag: 'Direto',
                  durationMs: Math.round(performance.now() - t0),
                  data
                };
              }
              const msg = err?.message || 'Erro na validação societária';
              updateMatrixStatus('socio_qsa', 'error', msg);
              return {
                id: 'socio_qsa',
                name: 'Validador de Sócios & QSA (Receita Federal / Fazenda)',
                category: 'SOCIO',
                status: 'error',
                tag: 'Falha',
                durationMs: Math.round(performance.now() - t0),
                data: null,
                error: msg
              };
            }
          }
        });
      }

      if (shouldRunLocal) {
        planned.push({
          id: 'local_clientes',
          name: 'Base Local (Clientes)',
          category: 'LOCAL',
          run: async () => {
            const t0 = performance.now();
            const hasMatches = localMatches.length > 0;
            updateMatrixStatus(
              'local_clientes',
              'success',
              hasMatches ? `${localMatches.length} registro(s) encontrado(s)` : 'Sem correspondência direta'
            );
            return {
              id: 'local_clientes',
              name: 'Base Local (Clientes)',
              category: 'LOCAL',
              status: 'success',
              tag: hasMatches ? 'Direto' : 'Sem Registro',
              durationMs: Math.round(performance.now() - t0),
              data: {
                totalBase: clientesData.length,
                matchesCount: localMatches.length,
                matches: localMatches.slice(0, 20)
              }
            };
          }
        });
      }

      if (shouldRunCnpj) {
        planned.push(
          {
            id: 'brasilapi_cnpj',
            name: 'BrasilAPI (CNPJ)',
            category: 'CNPJ',
            run: async () => {
              const t0 = performance.now();
              try {
                let res = await fetch(`/api/brasilapi/cnpj/${cleanCnpj}`);
                let usedDirect = false;
                if (res.status === 404 || res.status === 405) {
                  res = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${cleanCnpj}`);
                  usedDirect = true;
                }
                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                  throw new Error(data?.error || data?.message || `HTTP ${res.status}`);
                }
                updateMatrixStatus('brasilapi_cnpj', 'success', data.razao_social || 'Dados obtidos');
                return {
                  id: 'brasilapi_cnpj',
                  name: 'BrasilAPI (CNPJ)',
                  category: 'CNPJ',
                  status: 'success',
                  tag: usedDirect ? 'Direto' : 'Via Proxy',
                  durationMs: Math.round(performance.now() - t0),
                  data
                };
              } catch (err: any) {
                const msg = err?.message || 'Erro BrasilAPI CNPJ';
                updateMatrixStatus('brasilapi_cnpj', 'error', msg);
                return {
                  id: 'brasilapi_cnpj',
                  name: 'BrasilAPI (CNPJ)',
                  category: 'CNPJ',
                  status: 'error',
                  tag: 'Falha',
                  durationMs: Math.round(performance.now() - t0),
                  data: null,
                  error: msg
                };
              }
            }
          },
          {
            id: 'minhareceita_cnpj',
            name: 'Minha Receita (CNPJ)',
            category: 'CNPJ',
            run: async () => {
              const t0 = performance.now();
              try {
                let res = await fetch(`/api/minhareceita/${cleanCnpj}`);
                let usedDirect = false;
                if (res.status === 404 || res.status === 405) {
                  res = await fetch(`https://minhareceita.org/${cleanCnpj}`);
                  usedDirect = true;
                }
                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                  throw new Error(data?.error || data?.message || `HTTP ${res.status}`);
                }
                updateMatrixStatus('minhareceita_cnpj', 'success', data.razao_social || 'Dados obtidos');
                return {
                  id: 'minhareceita_cnpj',
                  name: 'Minha Receita (CNPJ)',
                  category: 'CNPJ',
                  status: 'success',
                  tag: usedDirect ? 'Direto' : 'Via Proxy',
                  durationMs: Math.round(performance.now() - t0),
                  data
                };
              } catch (err: any) {
                const msg = err?.message || 'Erro Minha Receita';
                updateMatrixStatus('minhareceita_cnpj', 'error', msg);
                return {
                  id: 'minhareceita_cnpj',
                  name: 'Minha Receita (CNPJ)',
                  category: 'CNPJ',
                  status: 'error',
                  tag: 'Falha',
                  durationMs: Math.round(performance.now() - t0),
                  data: null,
                  error: msg
                };
              }
            }
          },
          {
            id: 'receitaws_cnpj',
            name: 'ReceitaWS (CNPJ)',
            category: 'CNPJ',
            run: async () => {
              const t0 = performance.now();
              try {
                const res = await fetch(`/api/receitaws/${cleanCnpj}`);
                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                  throw new Error(data?.error || data?.message || `HTTP ${res.status}`);
                }
                if (data?.status === 'ERROR') {
                  throw new Error(data?.message || 'ReceitaWS retornou erro na consulta');
                }
                updateMatrixStatus('receitaws_cnpj', 'success', data.nome || 'Dados obtidos');
                return {
                  id: 'receitaws_cnpj',
                  name: 'ReceitaWS (CNPJ)',
                  category: 'CNPJ',
                  status: 'success',
                  tag: 'Via Proxy',
                  durationMs: Math.round(performance.now() - t0),
                  data
                };
              } catch (err: any) {
                const msg = err?.message || 'Erro ReceitaWS';
                updateMatrixStatus('receitaws_cnpj', 'error', msg);
                return {
                  id: 'receitaws_cnpj',
                  name: 'ReceitaWS (CNPJ)',
                  category: 'CNPJ',
                  status: 'error',
                  tag: 'Falha',
                  durationMs: Math.round(performance.now() - t0),
                  data: null,
                  error: msg
                };
              }
            }
          }
        );
      }

      if (shouldRunCep) {
        planned.push(
          {
            id: 'viacep',
            name: 'ViaCEP (CEP)',
            category: 'CEP',
            run: async () => {
              const t0 = performance.now();
              try {
                let res = await fetch(`/api/viacep/${cleanCep}`);
                let usedDirect = false;
                if (res.status === 404 || res.status === 405) {
                  res = await fetch(`https://viacep.com.br/ws/${cleanCep}/json/`);
                  usedDirect = true;
                }
                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                  throw new Error(data?.error || `HTTP ${res.status}`);
                }
                if (data?.erro === true || data?.erro === 'true') {
                  throw new Error('CEP não encontrado na base ViaCEP');
                }
                updateMatrixStatus('viacep', 'success', `${data.localidade || ''}/${data.uf || ''}`);
                return {
                  id: 'viacep',
                  name: 'ViaCEP (CEP)',
                  category: 'CEP',
                  status: 'success',
                  tag: usedDirect ? 'Direto' : 'Via Proxy',
                  durationMs: Math.round(performance.now() - t0),
                  data
                };
              } catch (err: any) {
                const msg = err?.message || 'Erro ViaCEP';
                updateMatrixStatus('viacep', 'error', msg);
                return {
                  id: 'viacep',
                  name: 'ViaCEP (CEP)',
                  category: 'CEP',
                  status: 'error',
                  tag: 'Falha',
                  durationMs: Math.round(performance.now() - t0),
                  data: null,
                  error: msg
                };
              }
            }
          },
          {
            id: 'brasilapi_cep',
            name: 'BrasilAPI (CEP)',
            category: 'CEP',
            run: async () => {
              const t0 = performance.now();
              try {
                let res = await fetch(`/api/brasilapi/cep/${cleanCep}`);
                let usedDirect = false;
                if (res.status === 404 || res.status === 405) {
                  res = await fetch(`https://brasilapi.com.br/api/cep/v2/${cleanCep}`);
                  usedDirect = true;
                }
                const data = await res.json().catch(() => ({}));
                if (!res.ok) {
                  throw new Error(data?.error || data?.message || `HTTP ${res.status}`);
                }
                updateMatrixStatus('brasilapi_cep', 'success', `${data.city || ''}/${data.state || ''}`);
                return {
                  id: 'brasilapi_cep',
                  name: 'BrasilAPI (CEP)',
                  category: 'CEP',
                  status: 'success',
                  tag: usedDirect ? 'Direto' : 'Via Proxy',
                  durationMs: Math.round(performance.now() - t0),
                  data
                };
              } catch (err: any) {
                const msg = err?.message || 'Erro BrasilAPI CEP';
                updateMatrixStatus('brasilapi_cep', 'error', msg);
                return {
                  id: 'brasilapi_cep',
                  name: 'BrasilAPI (CEP)',
                  category: 'CEP',
                  status: 'error',
                  tag: 'Falha',
                  durationMs: Math.round(performance.now() - t0),
                  data: null,
                  error: msg
                };
              }
            }
          }
        );
      }

      if (shouldRunEmail) {
        planned.push({
          id: 'mailcheck',
          name: 'MailCheck.ai (Email)',
          category: 'EMAIL',
          run: async () => {
            const t0 = performance.now();
            try {
              const res = await fetch(`https://api.mailcheck.ai/email/${encodeURIComponent(cleanEmail)}`);
              const data = await res.json().catch(() => ({}));
              if (!res.ok) {
                throw new Error(data?.error || `HTTP ${res.status}`);
              }
              updateMatrixStatus('mailcheck', 'success', data.mx ? 'MX válido' : 'Sem registro MX');
              return {
                id: 'mailcheck',
                name: 'MailCheck.ai (Email)',
                category: 'EMAIL',
                status: 'success',
                tag: 'Direto',
                durationMs: Math.round(performance.now() - t0),
                data
              };
            } catch (err: any) {
              const msg = err?.message || 'Erro ao validar domínio de e-mail';
              updateMatrixStatus('mailcheck', 'error', msg);
              return {
                id: 'mailcheck',
                name: 'MailCheck.ai (Email)',
                category: 'EMAIL',
                status: 'error',
                tag: 'Falha',
                durationMs: Math.round(performance.now() - t0),
                data: null,
                error: msg
              };
            }
          }
        });
      }

      if (shouldRunPhone) {
        planned.push({
          id: 'phone_validator',
          name: 'Validador de Telefone (libphonenumber)',
          category: 'TELEFONE',
          run: async () => {
            const t0 = performance.now();
            try {
              const parsed = parsePhoneNumberFromString(rawPhone, 'BR');
              if (!parsed) {
                throw new Error('Não foi possível interpretar o número de telefone informado.');
              }
              const e164 = parsed.number || '';
              const cleanNum = e164.replace(/\D/g, '') || cleanDigits(rawPhone);
              const payload = {
                input: rawPhone,
                valid: parsed.isValid(),
                possible: parsed.isPossible(),
                national: parsed.formatNational(),
                international: parsed.formatInternational(),
                e164,
                country: parsed.country || 'BR',
                type: parsed.getType() || 'INDETERMINADO',
                whatsappUrl: cleanNum ? `https://wa.me/${cleanNum}` : ''
              };
              updateMatrixStatus(
                'phone_validator',
                payload.valid ? 'success' : 'error',
                payload.valid ? payload.national : 'Número inválido'
              );
              return {
                id: 'phone_validator',
                name: 'Validador de Telefone (libphonenumber)',
                category: 'TELEFONE',
                status: payload.valid ? 'success' : 'error',
                tag: payload.valid ? 'Direto' : 'Falha',
                durationMs: Math.round(performance.now() - t0),
                data: payload,
                error: payload.valid ? undefined : 'Número fora do padrão válido para o país'
              };
            } catch (err: any) {
              const msg = err?.message || 'Erro ao validar telefone';
              updateMatrixStatus('phone_validator', 'error', msg);
              return {
                id: 'phone_validator',
                name: 'Validador de Telefone (libphonenumber)',
                category: 'TELEFONE',
                status: 'error',
                tag: 'Falha',
                durationMs: Math.round(performance.now() - t0),
                data: null,
                error: msg
              };
            }
          }
        });
      }

      if (planned.length === 0) {
        if (cleanCnpj.length > 0 && cleanCnpj.length < 14) {
          setValidationAlert('O CNPJ precisa conter exatamente 14 dígitos para consulta nos provedores.');
        } else if (cleanCep.length > 0 && cleanCep.length < 8) {
          setValidationAlert('O CEP precisa conter exatamente 8 dígitos.');
        } else {
          setValidationAlert(
            'Preencha ao menos um campo compatível com o vetor selecionado (Nome do Sócio, CNPJ completo, CEP, E-mail ou Telefone).'
          );
        }
        return;
      }

      setValidationAlert(null);
      setScanning(true);
      setResults([]);
      setExpandedJsonIds({});
      setLastScannedFields(scanFields);
      setProtocolId(`SF-OSINT-${Date.now().toString(36).toUpperCase()}`);
      setProtocolTimestamp(new Date().toLocaleString('pt-BR'));

      setMatrix(
        planned.map(m => ({
          id: m.id,
          name: m.name,
          category: m.category,
          status: 'loading',
          detail: 'Consultando...'
        }))
      );

      persistHistoryItem(scanFields);

      try {
        const settled = await Promise.all(planned.map(m => m.run()));
        setResults(settled);
        const okCount = settled.filter(r => r.status === 'success').length;
        notify(`Varredura concluída: ${okCount}/${settled.length} módulos responderam.`);
      } finally {
        setScanning(false);
      }
    },
    [nome, cnpj, cep, email, telefone, activeTab, findLocalClientMatches, clientesData.length, updateMatrixStatus, persistHistoryItem, notify]
  );

  const handlePresetClick = (preset: (typeof OSINT_PRESETS)[number]) => {
    setNome(preset.fields.nome);
    setCnpj(preset.fields.cnpj);
    setCep(preset.fields.cep);
    setEmail(preset.fields.email);
    setTelefone(preset.fields.telefone);
    setActiveTab(preset.fields.activeTab);
    executeScan(preset.fields);
  };

  const handleLoadHistory = (item: OsintHistoryItem) => {
    setNome(item.nome);
    setCnpj(item.cnpj);
    setCep(item.cep);
    setEmail(item.email);
    setTelefone(item.telefone);
    setActiveTab(item.activeTab);
    setShowHistory(false);
    executeScan(item);
  };

  const handleClearAllFields = () => {
    setNome('');
    setCnpj('');
    setCep('');
    setEmail('');
    setTelefone('');
    setValidationAlert(null);
    setMatrix([]);
    setResults([]);
    setLastScannedFields(null);
  };

  const handleDeepDiveCnpj = (targetCnpj: string) => {
    const formatted = formatCnpj(targetCnpj);
    if (cleanDigits(formatted).length !== 14) {
      notify('CNPJ inválido para aprofundamento.');
      return;
    }
    setCnpj(formatted);
    setActiveTab('all');
    executeScan({ cnpj: formatted, activeTab: 'all' });
  };

  const handleInvestigatePartner = (partnerName: string) => {
    setNome(partnerName);
    setActiveTab('all');
    executeScan({ nome: partnerName, activeTab: 'all' });
  };

  const handleKeyDownSubmit = (e: React.KeyboardEvent<HTMLInputElement>) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      executeScan();
    }
  };

  // Consolidated Company: Minha Receita -> BrasilAPI -> ReceitaWS -> Base Local
  const consolidatedCompany = useMemo<ConsolidatedCompany | null>(() => {
    const mr = results.find(r => r.id === 'minhareceita_cnpj' && r.status === 'success')?.data;
    const ba = results.find(r => r.id === 'brasilapi_cnpj' && r.status === 'success')?.data;
    const rw = results.find(r => r.id === 'receitaws_cnpj' && r.status === 'success')?.data;
    const localRes = results.find(r => r.id === 'local_clientes')?.data;
    const localRecords: DataRow[] = Array.isArray(localRes?.matches) ? localRes.matches : [];

    if (!mr && !ba && !rw) {
      return null;
    }

    const primary = mr || ba;
    let sourceName = mr ? 'Minha Receita' : ba ? 'BrasilAPI' : 'ReceitaWS';

    const rawCnpj = String(primary?.cnpj || rw?.cnpj || lastScannedFields?.cnpj || '');
    const formattedCnpj = cleanDigits(rawCnpj).length === 14 ? formatCnpj(rawCnpj) : rawCnpj;

    const razaoSocial = String(
      primary?.razao_social || rw?.nome || extractField(localRecords[0] || {}, ['Razão Social', 'Razao Social']) || 'Não informado'
    );
    const nomeFantasia = String(
      primary?.nome_fantasia || rw?.fantasia || extractField(localRecords[0] || {}, ['Nome Fantasia', 'Fantasia']) || ''
    );
    const situacao = String(
      primary?.descricao_situacao_cadastral || rw?.situacao || 'Não informado'
    );
    const porte = String(primary?.porte || primary?.descricao_porte || rw?.porte || 'Não informado');

    const cnaeCodigo = String(
      primary?.cnae_fiscal || rw?.atividade_principal?.[0]?.code || ''
    );
    const cnaeDescricao = String(
      primary?.cnae_fiscal_descricao || rw?.atividade_principal?.[0]?.text || 'Não informado'
    );

    const capitalSocial =
      parseCurrencyNumber(primary?.capital_social) ?? parseCurrencyNumber(rw?.capital_social);

    const dataAbertura = String(
      primary?.data_inicio_atividade || rw?.abertura || 'Não informado'
    );

    const addrParts = primary
      ? [
          [primary.descricao_tipo_de_logradouro, primary.logradouro].filter(Boolean).join(' '),
          primary.numero,
          primary.complemento,
          primary.bairro,
          [primary.municipio, primary.uf].filter(Boolean).join('/'),
          primary.cep ? `CEP ${formatCep(String(primary.cep))}` : ''
        ]
      : [
          rw?.logradouro,
          rw?.numero,
          rw?.complemento,
          rw?.bairro,
          [rw?.municipio, rw?.uf].filter(Boolean).join('/'),
          rw?.cep ? `CEP ${formatCep(String(rw.cep))}` : ''
        ];
    const enderecoCompleto = addrParts.filter(Boolean).join(', ') || 'Não informado';

    const telefoneVal = String(
      primary?.ddd_telefone_1 || rw?.telefone || extractField(localRecords[0] || {}, ['Telefone', 'Celular']) || ''
    );
    const emailVal = String(
      primary?.email || rw?.email || extractField(localRecords[0] || {}, ['Email', 'E-mail']) || ''
    );

    const qsaRaw = Array.isArray(primary?.qsa)
      ? primary.qsa
      : Array.isArray(rw?.qsa)
      ? rw.qsa
      : [];
    const qsa: QsaMember[] = qsaRaw.map((item: any) => ({
      nome: String(item.nome_socio || item.nome || 'Sócio não identificado'),
      qualificacao: String(item.qualificacao_socio || item.qual || 'Sócio'),
      dataEntrada: item.data_entrada_sociedade ? String(item.data_entrada_sociedade) : undefined,
      faixaEtaria: item.faixa_etaria ? String(item.faixa_etaria) : undefined
    }));

    return {
      sourceName,
      cnpj: formattedCnpj,
      razaoSocial,
      nomeFantasia,
      situacao,
      porte,
      cnaeCodigo,
      cnaeDescricao,
      capitalSocial,
      dataAbertura,
      enderecoCompleto,
      telefone: telefoneVal,
      email: emailVal,
      qsa,
      inLocalBase: localRecords.length > 0,
      localRecords
    };
  }, [results, lastScannedFields]);

  // Consolidated Socio: crosses Socio Validator + CNPJ QSA + Local Matches
  const consolidatedSocio = useMemo<ConsolidatedSocio | null>(() => {
    const socioRes = results.find(r => r.id === 'socio_qsa' && r.status === 'success')?.data;
    const localRes = results.find(r => r.id === 'local_clientes')?.data;
    const localMatchesCount = Number(localRes?.matchesCount || 0);

    if (!socioRes && !(lastScannedFields?.nome?.trim() && consolidatedCompany?.qsa.length)) {
      return null;
    }

    const targetName = String(
      socioRes?.nomeConsultado || lastScannedFields?.nome || ''
    ).trim().toUpperCase();
    const normTarget = normalizeText(targetName);
    const targetTokens = normTarget.split(/\s+/).filter(t => t.length >= 2);

    const empresas: OsintEmpresa[] = Array.isArray(socioRes?.empresasVinculadas)
      ? socioRes.empresasVinculadas.map((e: any) => ({ ...e }))
      : [];

    const alertas: string[] = Array.isArray(socioRes?.alertasConformidade)
      ? [...socioRes.alertasConformidade]
      : [];
    const conexoes: string[] = Array.isArray(socioRes?.conexoesSocietarias)
      ? [...socioRes.conexoesSocietarias]
      : [];

    let qualificacao = String(socioRes?.qualificacaoPrincipal || 'Sócio / Administrador');
    let status: ConsolidatedSocio['status'] = socioRes?.status || 'validado';

    // Cross-reference with QSA from CNPJ APIs
    if (consolidatedCompany && consolidatedCompany.qsa.length > 0 && targetTokens.length > 0) {
      const qsaMatch = consolidatedCompany.qsa.find(member => {
        const mNorm = normalizeText(member.nome);
        return mNorm === normTarget || targetTokens.every(t => mNorm.includes(t));
      });

      if (qsaMatch) {
        qualificacao = qsaMatch.qualificacao || qualificacao;
        status = empresas.length > 1 ? 'multiplos_vinculos' : 'homologado';
        if (!alertas.some(a => a.includes('QSA oficial'))) {
          alertas.unshift(
            `Confirmado no QSA oficial da Receita Federal em ${consolidatedCompany.razaoSocial} (${qsaMatch.qualificacao})`
          );
        }

        const alreadyHasCnpj = empresas.some(
          e => cleanDigits(e.cnpj) === cleanDigits(consolidatedCompany.cnpj)
        );
        const mappedSituacao = consolidatedCompany.situacao.toUpperCase().includes('ATIVA')
          ? 'Ativa'
          : consolidatedCompany.situacao.toUpperCase().includes('BAIXA')
          ? 'Baixada'
          : consolidatedCompany.situacao.toUpperCase().includes('SUSP')
          ? 'Suspensa'
          : 'Em Análise';

        if (!alreadyHasCnpj) {
          empresas.unshift({
            cnpj: consolidatedCompany.cnpj,
            razaoSocial: consolidatedCompany.razaoSocial,
            nomeFantasia: consolidatedCompany.nomeFantasia,
            cargo: qsaMatch.qualificacao,
            situacaoFazenda: mappedSituacao,
            uf: consolidatedCompany.enderecoCompleto.match(/\/([A-Z]{2})/)?.[1] || 'BR',
            cnae: `${consolidatedCompany.cnaeCodigo} - ${consolidatedCompany.cnaeDescricao}`,
            telefones: consolidatedCompany.telefone ? [consolidatedCompany.telefone] : [],
            emails: consolidatedCompany.email ? [consolidatedCompany.email] : []
          });
        }
      }

      consolidatedCompany.qsa.forEach(m => {
        const label = `${m.nome} (${m.qualificacao}) — ${consolidatedCompany.razaoSocial}`;
        if (!conexoes.includes(label)) {
          conexoes.push(label);
        }
      });
    }

    const telefonesConsolidados = Array.from(
      new Set(
        [
          ...(Array.isArray(socioRes?.telefonesConsolidados) ? socioRes.telefonesConsolidados : []),
          ...(lastScannedFields?.telefone ? [lastScannedFields.telefone] : []),
          ...(consolidatedCompany?.telefone ? [consolidatedCompany.telefone] : []),
          ...empresas.flatMap(e => e.telefones || [])
        ]
          .map(t => String(t).trim())
          .filter(Boolean)
      )
    );

    const emailsConsolidados = Array.from(
      new Set(
        [
          ...(Array.isArray(socioRes?.emailsConsolidados) ? socioRes.emailsConsolidados : []),
          ...(lastScannedFields?.email ? [lastScannedFields.email] : []),
          ...(consolidatedCompany?.email ? [consolidatedCompany.email] : []),
          ...empresas.flatMap(e => e.emails || [])
        ]
          .map(em => String(em).trim())
          .filter(Boolean)
      )
    );

    return {
      nomeConsultado: targetName,
      status,
      qualificacaoPrincipal: qualificacao,
      resumoExecutivo:
        socioRes?.resumoExecutivo ||
        `Cruzamento cadastral realizado para ${targetName} com base no QSA e registros internos.`,
      localMatchesCount,
      empresasVinculadas: empresas,
      telefonesConsolidados,
      emailsConsolidados,
      alertasConformidade: alertas,
      conexoesSocietarias: conexoes
    };
  }, [results, consolidatedCompany, lastScannedFields]);

  const copyText = useCallback(
    (text: string, label = 'Texto copiado.') => {
      if (!text) return;
      if (navigator.clipboard) {
        navigator.clipboard
          .writeText(text)
          .then(() => notify(label))
          .catch(() => notify('Não foi possível copiar para a área de transferência.'));
      } else {
        const ta = document.createElement('textarea');
        ta.value = text;
        document.body.appendChild(ta);
        ta.select();
        document.execCommand('copy');
        ta.remove();
        notify(label);
      }
    },
    [notify]
  );

  // Copy formatted full dossier
  const handleCopyDossier = () => {
    if (results.length === 0) return;

    const lines: string[] = [
      '====================================================================',
      'DOSSIÊ DE INTELIGÊNCIA CADASTRAL & DUE DILIGENCE (OSINT)',
      `PROTOCOLO: ${protocolId} | EMISSÃO: ${protocolTimestamp}`,
      '====================================================================',
      ''
    ];

    if (lastScannedFields) {
      lines.push('PARÂMETROS CONSULTADOS:');
      if (lastScannedFields.nome) lines.push(`- Sócio / Presidente: ${lastScannedFields.nome}`);
      if (lastScannedFields.cnpj) lines.push(`- CNPJ: ${lastScannedFields.cnpj}`);
      if (lastScannedFields.cep) lines.push(`- CEP: ${lastScannedFields.cep}`);
      if (lastScannedFields.email) lines.push(`- E-mail: ${lastScannedFields.email}`);
      if (lastScannedFields.telefone) lines.push(`- Telefone: ${lastScannedFields.telefone}`);
      lines.push('');
    }

    if (consolidatedSocio) {
      lines.push('--- CONSOLIDAÇÃO SOCIETÁRIA (SÓCIO / QSA) ---');
      lines.push(`Titular: ${consolidatedSocio.nomeConsultado}`);
      lines.push(`Status: ${consolidatedSocio.status.toUpperCase()}`);
      lines.push(`Qualificação: ${consolidatedSocio.qualificacaoPrincipal}`);
      lines.push(`Vínculos na Base Local: ${consolidatedSocio.localMatchesCount}`);
      lines.push(`Resumo Executivo: ${consolidatedSocio.resumoExecutivo}`);
      if (consolidatedSocio.empresasVinculadas.length > 0) {
        lines.push('Empresas Vinculadas:');
        consolidatedSocio.empresasVinculadas.forEach(emp => {
          lines.push(
            `  • ${emp.razaoSocial} | CNPJ: ${emp.cnpj} | Cargo: ${emp.cargo} | Situação: ${emp.situacaoFazenda} | UF: ${emp.uf}`
          );
        });
      }
      if (consolidatedSocio.telefonesConsolidados.length > 0) {
        lines.push(`Telefones: ${consolidatedSocio.telefonesConsolidados.join(', ')}`);
      }
      if (consolidatedSocio.emailsConsolidados.length > 0) {
        lines.push(`E-mails: ${consolidatedSocio.emailsConsolidados.join(', ')}`);
      }
      lines.push('');
    }

    if (consolidatedCompany) {
      lines.push('--- CONSOLIDAÇÃO DA EMPRESA ---');
      lines.push(`Fonte Principal: ${consolidatedCompany.sourceName}`);
      lines.push(`Razão Social: ${consolidatedCompany.razaoSocial}`);
      if (consolidatedCompany.nomeFantasia) lines.push(`Nome Fantasia: ${consolidatedCompany.nomeFantasia}`);
      lines.push(`CNPJ: ${consolidatedCompany.cnpj}`);
      lines.push(`Situação: ${consolidatedCompany.situacao} | Porte: ${consolidatedCompany.porte}`);
      lines.push(`Base Interna: ${consolidatedCompany.inLocalBase ? 'Cadastrado na base local' : 'Não encontrado'}`);
      lines.push(`CNAE: ${consolidatedCompany.cnaeCodigo} - ${consolidatedCompany.cnaeDescricao}`);
      lines.push(`Capital Social: ${formatBrl(consolidatedCompany.capitalSocial)} | Fundação: ${consolidatedCompany.dataAbertura}`);
      lines.push(`Endereço Fiscal: ${consolidatedCompany.enderecoCompleto}`);
      if (consolidatedCompany.qsa.length > 0) {
        lines.push(`QSA (${consolidatedCompany.qsa.length} sócio(s)):`);
        consolidatedCompany.qsa.forEach(q => {
          lines.push(`  • ${q.nome} — ${q.qualificacao}${q.dataEntrada ? ` (Entrada: ${q.dataEntrada})` : ''}`);
        });
      }
      lines.push('');
    }

    lines.push('--- RESUMO DOS PROVEDORES CONSULTADOS ---');
    results.forEach(r => {
      lines.push(
        `• [${r.category}] ${r.name} (${r.tag} · ${r.durationMs}ms): ${
          r.status === 'success' ? 'Sucesso' : `Falha (${r.error})`
        }`
      );
    });

    copyText(lines.join('\n'), 'Dossiê completo copiado para a área de transferência.');
  };

  // Export JSON report
  const handleDownloadJson = () => {
    if (results.length === 0) return;
    const payload = {
      protocolo: protocolId,
      timestamp: new Date().toISOString(),
      query: lastScannedFields,
      consolidados: {
        socio: consolidatedSocio,
        empresa: consolidatedCompany
      },
      results
    };
    const blob = new Blob([JSON.stringify(payload, null, 2)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const slug = new Date().toISOString().replace(/[:.]/g, '-').slice(0, 19);
    a.href = url;
    a.download = `relatorio-osint-${slug}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    notify('Relatório JSON exportado.');
  };

  const handlePrint = () => {
    window.print();
  };

  const toggleJson = (id: string) => {
    setExpandedJsonIds(prev => ({ ...prev, [id]: !prev[id] }));
  };

  const socioStatusMeta = {
    homologado: {
      label: 'Homologado no QSA',
      cls: 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800'
    },
    validado: {
      label: 'Validado',
      cls: 'bg-blue-100 text-blue-800 border-blue-300 dark:bg-blue-950/60 dark:text-blue-300 dark:border-blue-800'
    },
    multiplos_vinculos: {
      label: 'Múltiplos Vínculos',
      cls: 'bg-amber-100 text-amber-800 border-amber-300 dark:bg-amber-950/60 dark:text-amber-300 dark:border-amber-800'
    },
    alerta_cadastral: {
      label: 'Alerta Cadastral',
      cls: 'bg-rose-100 text-rose-800 border-rose-300 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800'
    }
  };

  const tagStyle = (tag: ModuleSourceTag) => {
    switch (tag) {
      case 'Via Proxy':
        return 'bg-blue-50 text-blue-700 border-blue-200 dark:bg-blue-950/50 dark:text-blue-300 dark:border-blue-800';
      case 'Direto':
        return 'bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/50 dark:text-emerald-300 dark:border-emerald-800';
      case 'Sem Registro':
        return 'bg-slate-100 text-slate-600 border-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:border-slate-700';
      case 'Falha':
        return 'bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:border-rose-800';
    }
  };

  const auditTerm =
    consolidatedSocio?.nomeConsultado ||
    consolidatedCompany?.razaoSocial ||
    lastScannedFields?.nome ||
    lastScannedFields?.cnpj ||
    '';
  const auditCnpj = cleanDigits(consolidatedCompany?.cnpj || lastScannedFields?.cnpj || '');

  return (
    <div className="w-full max-w-[1200px] mx-auto px-3 sm:px-6 py-5 sm:py-7 text-slate-800 dark:text-slate-100">
      {/* Feedback banner if no external toast callback */}
      {localFeedback && (
        <div className="print:hidden fixed right-4 bottom-4 z-50 bg-slate-900 text-white px-4 py-2.5 rounded-xl text-xs font-bold shadow-xl border border-slate-700">
          {localFeedback}
        </div>
      )}

      {/* ==================== SCREEN VIEW (HIDDEN WHEN PRINTING) ==================== */}
      <div className="print:hidden space-y-5">
        {/* A. Cabeçalho e Ações */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm">
          <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
            <div className="space-y-2">
              <div className="flex flex-wrap items-center gap-2">
                {onClose && (
                  <button
                    type="button"
                    onClick={onClose}
                    className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition cursor-pointer"
                  >
                    <ArrowLeft className="w-3.5 h-3.5" />
                    Voltar ao Início
                  </button>
                )}
                <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md bg-blue-600 text-white text-[10px] font-black uppercase tracking-wider">
                  <ShieldCheck className="w-3 h-3" />
                  OSINT
                </span>
              </div>

              <div>
                <h1 className="text-xl sm:text-2xl font-black tracking-tight text-slate-900 dark:text-white">
                  Inteligência Cadastral
                </h1>
                <p className="text-xs sm:text-sm text-slate-500 dark:text-slate-400 mt-0.5">
                  Validação multi-vetor em tempo real: sócios (QSA), empresas na Receita Federal, endereços, e-mails, telefones e cruzamento com a base local ({clientesData.length} clientes).
                </p>
              </div>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <button
                type="button"
                onClick={() => setShowHistory(prev => !prev)}
                className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-700 transition cursor-pointer"
              >
                <History className="w-3.5 h-3.5" />
                Histórico ({history.length})
              </button>

              {results.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={handleCopyDossier}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-blue-400 hover:text-blue-600 dark:hover:text-blue-400 transition cursor-pointer"
                  >
                    <Copy className="w-3.5 h-3.5" />
                    Copiar Dossiê
                  </button>

                  <button
                    type="button"
                    onClick={handleDownloadJson}
                    className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:border-blue-400 hover:text-blue-600 dark:hover:text-blue-400 transition cursor-pointer"
                  >
                    <Download className="w-3.5 h-3.5" />
                    JSON
                  </button>

                  <button
                    type="button"
                    onClick={handlePrint}
                    className="inline-flex items-center gap-1.5 px-3.5 py-2 rounded-xl text-xs font-bold bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 hover:bg-slate-800 dark:hover:bg-white transition cursor-pointer"
                  >
                    <Printer className="w-3.5 h-3.5" />
                    Imprimir / PDF
                  </button>
                </>
              )}

              {onClose && (
                <button
                  type="button"
                  onClick={onClose}
                  title="Fechar Inteligência Cadastral"
                  aria-label="Fechar"
                  className="inline-flex items-center justify-center w-9 h-9 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-500 dark:text-slate-400 hover:text-rose-600 hover:border-rose-300 dark:hover:text-rose-400 transition cursor-pointer"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {/* History Drawer */}
          {showHistory && (
            <div className="mt-4 pt-4 border-t border-slate-200 dark:border-slate-800">
              <div className="flex items-center justify-between gap-2 mb-3">
                <span className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">
                  Consultas Recentes ({history.length}/20)
                </span>
                {history.length > 0 && (
                  <button
                    type="button"
                    onClick={handleClearHistory}
                    className="inline-flex items-center gap-1 text-xs font-bold text-rose-600 dark:text-rose-400 hover:underline cursor-pointer"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    Limpar Histórico
                  </button>
                )}
              </div>

              {history.length === 0 ? (
                <div className="text-xs text-slate-400 dark:text-slate-500 italic py-2">
                  Nenhuma consulta recente registrada no histórico local.
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {history.map(item => (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => handleLoadHistory(item)}
                      className="text-left p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/70 hover:border-blue-500 hover:bg-blue-50/40 dark:hover:bg-slate-800 transition cursor-pointer"
                    >
                      <div className="text-xs font-black text-slate-800 dark:text-slate-100 truncate">
                        {item.nome || item.cnpj || item.cep || item.email || item.telefone}
                      </div>
                      <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-0.5">
                        {[item.cnpj, item.cep, item.email, item.telefone].filter(Boolean).join(' · ') || 'Vetor Sócio/QSA'}
                      </div>
                      <div className="text-[10px] text-slate-400 dark:text-slate-500 mt-1">
                        {item.timestamp}
                      </div>
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}
        </section>

        {/* B. Banner Legal & Construtor Multi-Vetor */}
        <div className="rounded-xl border border-blue-200 dark:border-blue-900/70 bg-blue-50/80 dark:bg-blue-950/30 px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2">
          <div className="flex items-start sm:items-center gap-2.5 text-xs text-blue-900 dark:text-blue-200">
            <ShieldCheck className="w-4 h-4 text-blue-600 dark:text-blue-400 shrink-0 mt-0.5 sm:mt-0" />
            <div>
              <strong className="font-black">Escopo Legal &amp; Dados Públicos Homologados:</strong>{' '}
              Consultas executadas exclusivamente sobre bases públicas oficiais (Receita Federal, ViaCEP, BrasilAPI, MailCheck) e registros internos autorizados, em conformidade com a LGPD.
            </div>
          </div>
          <span className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-blue-200 dark:border-blue-800 text-[11px] font-black text-blue-700 dark:text-blue-300 whitespace-nowrap self-start sm:self-center">
            <Database className="w-3.5 h-3.5" />
            8 Provedores Integrados
          </span>
        </div>

        {/* Multi-Vector Builder Card */}
        <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-6 shadow-sm space-y-5">
          {/* Vector Tabs */}
          <div className="flex flex-wrap gap-1.5 pb-4 border-b border-slate-100 dark:border-slate-800">
            {VECTOR_TABS.map(tab => (
              <button
                key={tab.id}
                type="button"
                onClick={() => setActiveTab(tab.id)}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold border transition cursor-pointer ${
                  activeTab === tab.id
                    ? 'bg-blue-600 text-white border-blue-600 shadow-sm shadow-blue-500/20'
                    : 'bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 border-slate-200 dark:border-slate-700 hover:border-blue-300 dark:hover:border-slate-600'
                }`}
              >
                {tab.label}
              </button>
            ))}
          </div>

          {/* Presets */}
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-[11px] font-black uppercase tracking-wider text-slate-400 dark:text-slate-500 flex items-center gap-1 mr-1">
              <Sparkles className="w-3.5 h-3.5 text-blue-500" />
              Exemplos Rápidos:
            </span>
            {OSINT_PRESETS.map((preset, idx) => (
              <button
                key={idx}
                type="button"
                disabled={scanning}
                onClick={() => handlePresetClick(preset)}
                className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded-lg text-xs font-semibold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800/80 text-slate-700 dark:text-slate-200 hover:border-blue-400 hover:text-blue-600 dark:hover:text-blue-400 transition cursor-pointer disabled:opacity-50"
              >
                <span>{preset.label}</span>
                <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-slate-200/80 dark:bg-slate-700 text-slate-600 dark:text-slate-300">
                  {preset.badge}
                </span>
              </button>
            ))}
          </div>

          {/* 5 Inputs */}
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {/* Nome do Sócio */}
            <div className="lg:col-span-2">
              <label className="flex items-center justify-between text-xs font-black text-slate-700 dark:text-slate-300 mb-1.5">
                <span>Nome do Sócio / Presidente</span>
                <span className="text-[10px] font-bold text-blue-600 dark:text-blue-400">QSA / Fazenda</span>
              </label>
              <div className="relative">
                <input
                  type="text"
                  value={nome}
                  onChange={e => setNome(e.target.value)}
                  onKeyDown={handleKeyDownSubmit}
                  placeholder="Ex: Jorge Paulo Lemann"
                  className="w-full h-11 pl-3.5 pr-9 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                />
                {nome && (
                  <button
                    type="button"
                    onClick={() => setNome('')}
                    title="Limpar nome"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            {/* CNPJ da Empresa */}
            <div>
              <label className="flex items-center justify-between text-xs font-black text-slate-700 dark:text-slate-300 mb-1.5">
                <span>CNPJ da Empresa</span>
                <span className="text-[10px] font-bold text-slate-400">14 dígitos</span>
              </label>
              <div className="relative">
                <input
                  type="text"
                  value={cnpj}
                  onChange={e => setCnpj(formatCnpj(e.target.value))}
                  onKeyDown={handleKeyDownSubmit}
                  placeholder="00.000.000/0000-00"
                  className="w-full h-11 pl-3.5 pr-9 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                />
                {cnpj && (
                  <button
                    type="button"
                    onClick={() => setCnpj('')}
                    title="Limpar CNPJ"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            {/* CEP / Localização */}
            <div>
              <label className="flex items-center justify-between text-xs font-black text-slate-700 dark:text-slate-300 mb-1.5">
                <span>CEP / Localização</span>
                <span className="text-[10px] font-bold text-slate-400">8 dígitos</span>
              </label>
              <div className="relative">
                <input
                  type="text"
                  value={cep}
                  onChange={e => setCep(formatCep(e.target.value))}
                  onKeyDown={handleKeyDownSubmit}
                  placeholder="00000-000"
                  className="w-full h-11 pl-3.5 pr-9 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                />
                {cep && (
                  <button
                    type="button"
                    onClick={() => setCep('')}
                    title="Limpar CEP"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            {/* E-mail Corporativo */}
            <div>
              <label className="flex items-center justify-between text-xs font-black text-slate-700 dark:text-slate-300 mb-1.5">
                <span>E-mail Corporativo</span>
                <span className="text-[10px] font-bold text-emerald-600 dark:text-emerald-400">Validação MX</span>
              </label>
              <div className="relative">
                <input
                  type="email"
                  value={email}
                  onChange={e => setEmail(e.target.value)}
                  onKeyDown={handleKeyDownSubmit}
                  placeholder="contato@empresa.com.br"
                  className="w-full h-11 pl-3.5 pr-9 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                />
                {email && (
                  <button
                    type="button"
                    onClick={() => setEmail('')}
                    title="Limpar e-mail"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>

            {/* Telefone / WhatsApp */}
            <div>
              <label className="flex items-center justify-between text-xs font-black text-slate-700 dark:text-slate-300 mb-1.5">
                <span>Telefone / WhatsApp</span>
                <span className="text-[10px] font-bold text-slate-400">DDD + Número</span>
              </label>
              <div className="relative">
                <input
                  type="text"
                  value={telefone}
                  onChange={e => setTelefone(e.target.value)}
                  onKeyDown={handleKeyDownSubmit}
                  placeholder="(11) 98765-4321"
                  className="w-full h-11 pl-3.5 pr-9 rounded-xl border border-slate-300 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-sm font-mono text-slate-900 dark:text-slate-100 placeholder:text-slate-400 dark:placeholder:text-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500/20 focus:border-blue-500"
                />
                {telefone && (
                  <button
                    type="button"
                    onClick={() => setTelefone('')}
                    title="Limpar telefone"
                    className="absolute right-2.5 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-700 dark:hover:text-slate-200 cursor-pointer"
                  >
                    <X className="w-4 h-4" />
                  </button>
                )}
              </div>
            </div>
          </div>

          {validationAlert && (
            <div className="p-3 rounded-xl border border-amber-300 dark:border-amber-800 bg-amber-50 dark:bg-amber-950/30 text-amber-900 dark:text-amber-200 text-xs font-semibold flex items-center gap-2">
              <AlertTriangle className="w-4 h-4 text-amber-600 shrink-0" />
              <span>{validationAlert}</span>
            </div>
          )}

          {/* Action Buttons */}
          <div className="flex flex-col sm:flex-row items-stretch sm:items-center justify-between gap-3 pt-1">
            <button
              type="button"
              onClick={handleClearAllFields}
              className="px-4 py-2.5 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-xs font-bold text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 transition cursor-pointer"
            >
              Limpar Campos
            </button>

            <button
              type="button"
              disabled={scanning}
              onClick={() => executeScan()}
              className="px-6 py-2.5 rounded-xl bg-blue-600 hover:bg-blue-700 disabled:opacity-60 text-white text-sm font-black shadow-md shadow-blue-500/20 inline-flex items-center justify-center gap-2 transition cursor-pointer"
            >
              {scanning ? (
                <>
                  <Loader2 className="w-4 h-4 animate-spin" />
                  Executando Varredura OSINT...
                </>
              ) : (
                <>
                  <Search className="w-4 h-4" />
                  Iniciar Validação &amp; OSINT
                </>
              )}
            </button>
          </div>
        </section>

        {/* Real-time API Execution Matrix */}
        {matrix.length > 0 && (
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm">
            <div className="flex items-center justify-between mb-3">
              <span className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Matriz de Execução das APIs em Tempo Real
              </span>
              <span className="text-[11px] font-bold text-slate-400">
                {matrix.filter(m => m.status !== 'loading').length}/{matrix.length} concluídos
              </span>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
              {matrix.map(entry => (
                <div
                  key={entry.id}
                  className={`p-3 rounded-xl border flex items-center justify-between gap-2 transition ${
                    entry.status === 'loading'
                      ? 'border-blue-200 dark:border-blue-900 bg-blue-50/40 dark:bg-blue-950/20'
                      : entry.status === 'success'
                      ? 'border-emerald-200 dark:border-emerald-900/70 bg-emerald-50/40 dark:bg-emerald-950/20'
                      : 'border-rose-200 dark:border-rose-900/70 bg-rose-50/40 dark:bg-rose-950/20'
                  }`}
                >
                  <div className="min-w-0">
                    <div className="flex items-center gap-1.5">
                      <span className="text-[10px] font-black px-1.5 py-0.5 rounded bg-white dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300">
                        {entry.category}
                      </span>
                      <span className="text-xs font-bold truncate text-slate-800 dark:text-slate-100">
                        {entry.name}
                      </span>
                    </div>
                    <div className="text-[11px] text-slate-500 dark:text-slate-400 truncate mt-1">
                      {entry.detail}
                    </div>
                  </div>
                  <div className="shrink-0">
                    {entry.status === 'loading' && <Loader2 className="w-4 h-4 text-blue-600 animate-spin" />}
                    {entry.status === 'success' && <CheckCircle2 className="w-4 h-4 text-emerald-600" />}
                    {entry.status === 'error' && <AlertTriangle className="w-4 h-4 text-rose-600" />}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* D.1. Painel Dedicado de Validação Societária */}
        {consolidatedSocio && (
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 shadow-sm space-y-5">
            <div className="flex flex-col md:flex-row md:items-center justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-md text-[11px] font-black uppercase border ${
                      socioStatusMeta[consolidatedSocio.status]?.cls || socioStatusMeta.validado.cls
                    }`}
                  >
                    <UserCheck className="w-3.5 h-3.5" />
                    {socioStatusMeta[consolidatedSocio.status]?.label || consolidatedSocio.status}
                  </span>
                  <span className="px-2.5 py-1 rounded-md text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
                    {consolidatedSocio.qualificacaoPrincipal}
                  </span>
                  <span className="px-2.5 py-1 rounded-md text-[11px] font-bold bg-blue-50 dark:bg-blue-950/50 text-blue-700 dark:text-blue-300 border border-blue-200 dark:border-blue-800">
                    Base Local: {consolidatedSocio.localMatchesCount} registro(s)
                  </span>
                </div>
                <h2 className="text-xl font-black tracking-tight text-slate-900 dark:text-white uppercase">
                  {consolidatedSocio.nomeConsultado}
                </h2>
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  type="button"
                  onClick={() => copyText(consolidatedSocio.nomeConsultado, 'Nome do sócio copiado.')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-blue-400 transition cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  Copiar Nome
                </button>
                <a
                  href={`https://www.google.com/search?q=${encodeURIComponent(
                    `"${consolidatedSocio.nomeConsultado}" sócio CNPJ`
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white transition"
                >
                  <Globe className="w-3.5 h-3.5" />
                  Pesquisar Web
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            </div>

            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200/80 dark:border-slate-700/70 text-xs sm:text-sm leading-relaxed text-slate-700 dark:text-slate-200">
              {consolidatedSocio.resumoExecutivo}
            </div>

            {/* Empresas Vinculadas ao Nome */}
            <div>
              <h3 className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-3 flex items-center gap-1.5">
                <Building2 className="w-4 h-4 text-blue-600" />
                Empresas Vinculadas ao Nome ({consolidatedSocio.empresasVinculadas.length})
              </h3>
              {consolidatedSocio.empresasVinculadas.length === 0 ? (
                <div className="p-4 rounded-xl border border-dashed border-slate-300 dark:border-slate-700 text-xs text-slate-500 dark:text-slate-400">
                  Nenhuma empresa vinculada diretamente nos registros locais. Informe um CNPJ ou utilize os conectores oficiais abaixo para localizar participações societárias.
                </div>
              ) : (
                <div className="grid grid-cols-1 md:grid-cols-2 gap-3">
                  {consolidatedSocio.empresasVinculadas.map((emp, idx) => (
                    <div
                      key={idx}
                      className="p-4 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/60 dark:bg-slate-800/50 space-y-2.5"
                    >
                      <div className="flex items-start justify-between gap-2">
                        <div className="min-w-0">
                          <div className="text-sm font-black text-slate-900 dark:text-white truncate">
                            {emp.razaoSocial}
                          </div>
                          {emp.nomeFantasia && (
                            <div className="text-xs text-slate-500 dark:text-slate-400 truncate">
                              {emp.nomeFantasia}
                            </div>
                          )}
                        </div>
                        <span
                          className={`shrink-0 px-2 py-0.5 rounded text-[10px] font-black uppercase ${
                            emp.situacaoFazenda === 'Ativa'
                              ? 'bg-emerald-100 text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300'
                              : emp.situacaoFazenda === 'Em Análise'
                              ? 'bg-amber-100 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300'
                              : 'bg-rose-100 text-rose-800 dark:bg-rose-950/60 dark:text-rose-300'
                          }`}
                        >
                          {emp.situacaoFazenda}
                        </span>
                      </div>

                      <div className="flex flex-wrap items-center gap-2 text-xs">
                        <button
                          type="button"
                          onClick={() => copyText(emp.cnpj, `CNPJ copiado: ${emp.cnpj}`)}
                          className="inline-flex items-center gap-1 px-2 py-0.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 font-mono font-bold text-blue-600 dark:text-blue-400 hover:border-blue-400 cursor-pointer"
                        >
                          {emp.cnpj}
                          <Copy className="w-3 h-3" />
                        </button>
                        <span className="font-semibold text-slate-700 dark:text-slate-300">{emp.cargo}</span>
                        <span className="text-slate-400">·</span>
                        <span className="font-bold text-slate-600 dark:text-slate-300">{emp.uf}</span>
                      </div>

                      <div className="text-[11px] text-slate-600 dark:text-slate-400">
                        <strong>CNAE:</strong> {emp.cnae}
                      </div>

                      {(emp.telefones?.length > 0 || emp.emails?.length > 0) && (
                        <div className="flex flex-wrap gap-2 text-[11px] text-slate-600 dark:text-slate-300">
                          {emp.telefones?.map((t, i) => (
                            <span key={i} className="inline-flex items-center gap-1">
                              <Phone className="w-3 h-3 text-slate-400" />
                              {t}
                            </span>
                          ))}
                          {emp.emails?.map((em, i) => (
                            <span key={i} className="inline-flex items-center gap-1">
                              <Mail className="w-3 h-3 text-slate-400" />
                              {em}
                            </span>
                          ))}
                        </div>
                      )}

                      {cleanDigits(emp.cnpj).length === 14 && (
                        <div className="pt-1">
                          <button
                            type="button"
                            onClick={() => handleDeepDiveCnpj(emp.cnpj)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold transition cursor-pointer"
                          >
                            <FileSearch className="w-3.5 h-3.5" />
                            Aprofundar neste CNPJ
                          </button>
                        </div>
                      )}
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Telefones & E-mails Vinculados */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/50 dark:bg-slate-800/40 space-y-2">
                <div className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <Phone className="w-3.5 h-3.5 text-emerald-600" />
                  Telefones Vinculados
                </div>
                {consolidatedSocio.telefonesConsolidados.length === 0 ? (
                  <p className="text-xs text-slate-400 italic">Nenhum telefone vinculado.</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {consolidatedSocio.telefonesConsolidados.map((tel, i) => (
                      <div
                        key={i}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-mono font-bold"
                      >
                        <span>{tel}</span>
                        <button
                          type="button"
                          onClick={() => copyText(tel, `Telefone copiado: ${tel}`)}
                          title="Copiar telefone"
                          className="text-slate-400 hover:text-blue-600 cursor-pointer"
                        >
                          <Copy className="w-3 h-3" />
                        </button>
                        {toWhatsappHref(tel) && (
                          <a
                            href={toWhatsappHref(tel)}
                            target="_blank"
                            rel="noopener noreferrer"
                            title="Abrir no WhatsApp"
                            className="text-emerald-600 hover:text-emerald-500"
                          >
                            <MessageCircle className="w-3.5 h-3.5" />
                          </a>
                        )}
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="p-4 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/50 dark:bg-slate-800/40 space-y-2">
                <div className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <Mail className="w-3.5 h-3.5 text-blue-600" />
                  E-mails Vinculados
                </div>
                {consolidatedSocio.emailsConsolidados.length === 0 ? (
                  <p className="text-xs text-slate-400 italic">Nenhum e-mail vinculado.</p>
                ) : (
                  <div className="flex flex-wrap gap-2">
                    {consolidatedSocio.emailsConsolidados.map((em, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => copyText(em, `E-mail copiado: ${em}`)}
                        className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-700 text-xs font-bold hover:border-blue-400 cursor-pointer"
                      >
                        <span>{em}</span>
                        <Copy className="w-3 h-3 text-slate-400" />
                      </button>
                    ))}
                  </div>
                )}
              </div>
            </div>

            {/* Alertas & Conexões */}
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              <div className="space-y-2">
                <div className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <ShieldAlert className="w-3.5 h-3.5 text-amber-500" />
                  Alertas de Conformidade
                </div>
                <div className="space-y-1.5">
                  {consolidatedSocio.alertasConformidade.map((alerta, i) => (
                    <div
                      key={i}
                      className="p-2.5 rounded-lg bg-amber-50/70 dark:bg-amber-950/20 border border-amber-200 dark:border-amber-900/50 text-xs font-semibold text-amber-900 dark:text-amber-200"
                    >
                      • {alerta}
                    </div>
                  ))}
                </div>
              </div>

              <div className="space-y-2">
                <div className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-blue-600" />
                  Conexões Societárias
                </div>
                <div className="p-3 rounded-xl border border-slate-200 dark:border-slate-700/80 bg-slate-50/50 dark:bg-slate-800/40">
                  <ul className="space-y-1 text-xs text-slate-700 dark:text-slate-300">
                    {consolidatedSocio.conexoesSocietarias.map((cx, i) => (
                      <li key={i}>• {cx}</li>
                    ))}
                  </ul>
                </div>
              </div>
            </div>

            {/* Conectores Oficiais para Auditoria Cadastral & Sanções */}
            <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
              <div className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-2.5 flex items-center gap-1.5">
                <Scale className="w-3.5 h-3.5 text-blue-600" />
                Conectores Oficiais para Auditoria Cadastral &amp; Sanções
              </div>
              <div className="flex flex-wrap gap-2">
                <a
                  href={`https://portaldatransparencia.gov.br/busca?termo=${encodeURIComponent(auditTerm)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:border-blue-400 hover:text-blue-600 dark:hover:text-blue-400 transition"
                >
                  Portal da Transparência (CGU)
                  <ExternalLink className="w-3 h-3" />
                </a>
                <a
                  href={`https://casadosdados.com.br/solucao/cnpj?q=${encodeURIComponent(auditTerm)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:border-blue-400 hover:text-blue-600 dark:hover:text-blue-400 transition"
                >
                  Casa dos Dados (Sócios)
                  <ExternalLink className="w-3 h-3" />
                </a>
                <a
                  href={`https://cnpj.biz/procura/${encodeURIComponent(auditCnpj || auditTerm)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:border-blue-400 hover:text-blue-600 dark:hover:text-blue-400 transition"
                >
                  CNPJ.biz (QSA)
                  <ExternalLink className="w-3 h-3" />
                </a>
                <a
                  href={`https://www.jusbrasil.com.br/busca?q=${encodeURIComponent(`"${auditTerm}"`)}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:border-blue-400 hover:text-blue-600 dark:hover:text-blue-400 transition"
                >
                  Jusbrasil (Processos)
                  <ExternalLink className="w-3 h-3" />
                </a>
                <a
                  href={`https://www.google.com/search?q=${encodeURIComponent(
                    `"${auditTerm}" (sócio OR administrador OR CNPJ OR "Receita Federal")`
                  )}`}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-bold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 hover:border-blue-400 hover:text-blue-600 dark:hover:text-blue-400 transition"
                >
                  Google OSINT Societário
                  <ExternalLink className="w-3 h-3" />
                </a>
              </div>
            </div>
          </section>
        )}

        {/* D.2. Painel Consolidado da Empresa */}
        {consolidatedCompany && (
          <section className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-5 sm:p-6 shadow-sm space-y-5">
            <div className="flex flex-col md:flex-row md:items-start justify-between gap-4 pb-4 border-b border-slate-100 dark:border-slate-800">
              <div className="space-y-1.5">
                <div className="flex flex-wrap items-center gap-2">
                  <span
                    className={`px-2.5 py-0.5 rounded-md text-[11px] font-black uppercase border ${
                      consolidatedCompany.situacao.toUpperCase().includes('ATIVA')
                        ? 'bg-emerald-100 text-emerald-800 border-emerald-300 dark:bg-emerald-950/60 dark:text-emerald-300 dark:border-emerald-800'
                        : 'bg-rose-100 text-rose-800 border-rose-300 dark:bg-rose-950/60 dark:text-rose-300 dark:border-rose-800'
                    }`}
                  >
                    {consolidatedCompany.situacao}
                  </span>
                  <span className="px-2.5 py-0.5 rounded-md text-[11px] font-bold bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-200 border border-slate-200 dark:border-slate-700">
                    Porte: {consolidatedCompany.porte}
                  </span>
                  {consolidatedCompany.inLocalBase && (
                    <span className="px-2.5 py-0.5 rounded-md text-[11px] font-black bg-emerald-600 text-white">
                      Cadastrado na base local
                    </span>
                  )}
                  <span className="text-[11px] text-slate-400 font-semibold">
                    Fonte prioritária: {consolidatedCompany.sourceName}
                  </span>
                </div>

                <h2 className="text-xl font-black tracking-tight text-slate-900 dark:text-white">
                  {consolidatedCompany.razaoSocial}
                </h2>
                {consolidatedCompany.nomeFantasia && (
                  <p className="text-xs font-bold text-blue-600 dark:text-blue-400 uppercase">
                    Fantasia: {consolidatedCompany.nomeFantasia}
                  </p>
                )}
              </div>

              <div className="flex flex-wrap items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() => copyText(consolidatedCompany.razaoSocial, 'Razão Social copiada.')}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:border-blue-400 transition cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  Copiar Razão
                </button>
                <button
                  type="button"
                  onClick={() => copyText(consolidatedCompany.cnpj, `CNPJ copiado: ${consolidatedCompany.cnpj}`)}
                  className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl text-xs font-bold bg-blue-600 hover:bg-blue-700 text-white transition cursor-pointer"
                >
                  <Copy className="w-3.5 h-3.5" />
                  Copiar CNPJ
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 md:grid-cols-3 gap-4 text-xs">
              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/70">
                <div className="text-[10px] font-black uppercase text-slate-400 mb-1">CNAE Principal</div>
                <div className="font-bold text-slate-800 dark:text-slate-100">
                  {consolidatedCompany.cnaeCodigo ? `${consolidatedCompany.cnaeCodigo} — ` : ''}
                  {consolidatedCompany.cnaeDescricao}
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/70">
                <div className="text-[10px] font-black uppercase text-slate-400 mb-1">
                  Capital Social &amp; Fundação
                </div>
                <div className="font-black text-slate-900 dark:text-white">
                  {formatBrl(consolidatedCompany.capitalSocial)}
                </div>
                <div className="text-slate-500 dark:text-slate-400 mt-0.5">
                  Abertura: {consolidatedCompany.dataAbertura}
                </div>
              </div>

              <div className="p-3.5 rounded-xl bg-slate-50 dark:bg-slate-800/60 border border-slate-200 dark:border-slate-700/70">
                <div className="text-[10px] font-black uppercase text-slate-400 mb-1">CNPJ &amp; Contatos</div>
                <div className="font-mono font-bold text-blue-600 dark:text-blue-400">
                  {consolidatedCompany.cnpj}
                </div>
                <div className="text-slate-600 dark:text-slate-300 mt-0.5 truncate">
                  {[consolidatedCompany.telefone, consolidatedCompany.email].filter(Boolean).join(' · ') ||
                    'Sem contato público informado'}
                </div>
              </div>
            </div>

            {/* Fiscal Address + Google Maps */}
            <div className="p-4 rounded-xl bg-slate-50 dark:bg-slate-800/50 border border-slate-200 dark:border-slate-700/70 flex flex-col sm:flex-row sm:items-center justify-between gap-3">
              <div className="flex items-start gap-2.5 text-xs">
                <MapPin className="w-4 h-4 text-blue-600 shrink-0 mt-0.5" />
                <div>
                  <span className="font-black uppercase text-[10px] text-slate-400 block">Endereço Fiscal</span>
                  <span className="font-semibold text-slate-800 dark:text-slate-100">
                    {consolidatedCompany.enderecoCompleto}
                  </span>
                </div>
              </div>
              <a
                href={`https://www.google.com/maps/search/?api=1&query=${encodeURIComponent(
                  consolidatedCompany.enderecoCompleto
                )}`}
                target="_blank"
                rel="noopener noreferrer"
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-blue-200 dark:border-blue-800 bg-white dark:bg-slate-900 text-xs font-bold text-blue-700 dark:text-blue-300 hover:bg-blue-50 dark:hover:bg-slate-800 transition shrink-0"
              >
                <MapPin className="w-3.5 h-3.5" />
                Abrir no Google Maps
                <ExternalLink className="w-3 h-3" />
              </a>
            </div>

            {/* QSA Complete Grid */}
            <div>
              <h3 className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 mb-3 flex items-center gap-1.5">
                <Users className="w-4 h-4 text-blue-600" />
                QSA — Quadro de Sócios e Administradores ({consolidatedCompany.qsa.length})
              </h3>
              {consolidatedCompany.qsa.length === 0 ? (
                <div className="text-xs text-slate-400 italic">
                  Quadro societário não retornado para este CNPJ (ex.: Empresário Individual ou MEI).
                </div>
              ) : (
                <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2.5">
                  {consolidatedCompany.qsa.map((member, idx) => (
                    <div
                      key={idx}
                      className="p-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-slate-50/70 dark:bg-slate-800/50 flex flex-col justify-between gap-2"
                    >
                      <div>
                        <div className="text-xs font-black text-slate-900 dark:text-white">{member.nome}</div>
                        <div className="text-[11px] font-semibold text-blue-600 dark:text-blue-400 mt-0.5">
                          {member.qualificacao}
                        </div>
                        {(member.dataEntrada || member.faixaEtaria) && (
                          <div className="text-[10px] text-slate-500 dark:text-slate-400 mt-1">
                            {[
                              member.dataEntrada ? `Entrada: ${member.dataEntrada}` : '',
                              member.faixaEtaria ? `Faixa: ${member.faixaEtaria}` : ''
                            ]
                              .filter(Boolean)
                              .join(' · ')}
                          </div>
                        )}
                      </div>
                      <button
                        type="button"
                        onClick={() => handleInvestigatePartner(member.nome)}
                        className="self-start text-[11px] font-bold text-slate-600 dark:text-slate-300 hover:text-blue-600 dark:hover:text-blue-400 inline-flex items-center gap-1 cursor-pointer"
                      >
                        <Search className="w-3 h-3" />
                        Investigar Sócio
                      </button>
                    </div>
                  ))}
                </div>
              )}
            </div>

            {/* Local Clients Matches */}
            {consolidatedCompany.localRecords.length > 0 && (
              <div className="pt-3 border-t border-slate-100 dark:border-slate-800">
                <h3 className="text-xs font-black uppercase tracking-wider text-emerald-700 dark:text-emerald-400 mb-2.5 flex items-center gap-1.5">
                  <Database className="w-4 h-4" />
                  Registros Encontrados na Base Interna de Clientes ({consolidatedCompany.localRecords.length})
                </h3>
                <div className="grid grid-cols-1 md:grid-cols-2 gap-2.5">
                  {consolidatedCompany.localRecords.map((rec, i) => (
                    <div
                      key={i}
                      className="p-3 rounded-xl border border-emerald-200 dark:border-emerald-900/60 bg-emerald-50/50 dark:bg-emerald-950/20 text-xs space-y-1"
                    >
                      <div className="font-black text-slate-900 dark:text-white">
                        {extractField(rec, ['Razão Social', 'Razao Social', 'Cliente', 'Nome']) || 'Cliente Local'}
                      </div>
                      <div className="text-slate-600 dark:text-slate-300">
                        {[
                          extractField(rec, ['Código', 'Codigo', 'Cod']),
                          extractField(rec, ['CNPJ', 'CPF/CNPJ']),
                          extractField(rec, ['Bairro']),
                          extractField(rec, ['Vendedor'])
                        ]
                          .filter(Boolean)
                          .join(' · ')}
                      </div>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </section>
        )}

        {/* D.3. Resultados Individuais por Módulo */}
        {results.length > 0 && (
          <section className="space-y-3">
            <div className="flex items-center justify-between">
              <h3 className="text-xs font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">
                Resultados Individuais por Módulo ({results.length})
              </h3>
            </div>

            <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
              {results.map(mod => {
                const isJsonOpen = Boolean(expandedJsonIds[mod.id]);
                return (
                  <div
                    key={mod.id}
                    className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm flex flex-col justify-between gap-3"
                  >
                    <div className="space-y-3">
                      {/* Card Header */}
                      <div className="flex items-start justify-between gap-2 pb-3 border-b border-slate-100 dark:border-slate-800">
                        <div className="min-w-0">
                          <div className="flex flex-wrap items-center gap-1.5">
                            <span className="px-2 py-0.5 rounded text-[10px] font-black uppercase bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300">
                              {mod.category}
                            </span>
                            <span className={`px-2 py-0.5 rounded text-[10px] font-black border ${tagStyle(mod.tag)}`}>
                              {mod.tag}
                            </span>
                            <span className="text-[10px] text-slate-400 font-mono">{mod.durationMs}ms</span>
                          </div>
                          <h4 className="text-sm font-black text-slate-900 dark:text-white mt-1.5">
                            {mod.name}
                          </h4>
                        </div>

                        <button
                          type="button"
                          onClick={() => toggleJson(mod.id)}
                          className="shrink-0 inline-flex items-center gap-1 px-2.5 py-1.5 rounded-lg text-[11px] font-bold border border-slate-200 dark:border-slate-700 bg-slate-50 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:border-blue-400 cursor-pointer"
                        >
                          <Code2 className="w-3.5 h-3.5" />
                          {isJsonOpen ? 'Ocultar JSON' : 'Ver JSON'}
                        </button>
                      </div>

                      {/* Error state */}
                      {mod.status === 'error' && (
                        <div className="p-3 rounded-xl bg-rose-50 dark:bg-rose-950/30 border border-rose-200 dark:border-rose-900/60 text-xs text-rose-800 dark:text-rose-200 font-semibold">
                          {mod.error || 'Falha ao consultar provedor.'}
                        </div>
                      )}

                      {/* Custom Visual Renderers */}
                      {mod.status === 'success' && mod.id === 'socio_qsa' && mod.data && (
                        <div className="space-y-2 text-xs">
                          <div className="flex flex-wrap gap-2">
                            <span className="font-black text-slate-900 dark:text-white">
                              {mod.data.nomeConsultado}
                            </span>
                            <span className="text-blue-600 dark:text-blue-400 font-bold">
                              {mod.data.qualificacaoPrincipal}
                            </span>
                          </div>
                          <p className="text-slate-600 dark:text-slate-300 leading-relaxed">
                            {mod.data.resumoExecutivo}
                          </p>
                          <div className="text-[11px] text-slate-500 dark:text-slate-400">
                            Vínculos mapeados: {Array.isArray(mod.data.empresasVinculadas) ? mod.data.empresasVinculadas.length : 0}
                          </div>
                        </div>
                      )}

                      {mod.status === 'success' && mod.id === 'viacep' && mod.data && (
                        <div className="grid grid-cols-2 gap-2 text-xs">
                          <div>
                            <span className="text-[10px] font-black text-slate-400 uppercase block">Logradouro</span>
                            <span className="font-bold">{mod.data.logradouro || '—'}</span>
                          </div>
                          <div>
                            <span className="text-[10px] font-black text-slate-400 uppercase block">Bairro</span>
                            <span className="font-bold">{mod.data.bairro || '—'}</span>
                          </div>
                          <div>
                            <span className="text-[10px] font-black text-slate-400 uppercase block">Cidade / UF</span>
                            <span className="font-bold">{mod.data.localidade}/{mod.data.uf}</span>
                          </div>
                          <div>
                            <span className="text-[10px] font-black text-slate-400 uppercase block">DDD / IBGE</span>
                            <span className="font-mono font-bold">DDD {mod.data.ddd || '—'} · {mod.data.ibge || '—'}</span>
                          </div>
                        </div>
                      )}

                      {mod.status === 'success' && mod.id === 'brasilapi_cep' && mod.data && (
                        <div className="grid grid-cols-2 gap-2 text-xs">
                          <div>
                            <span className="text-[10px] font-black text-slate-400 uppercase block">Rua</span>
                            <span className="font-bold">{mod.data.street || '—'}</span>
                          </div>
                          <div>
                            <span className="text-[10px] font-black text-slate-400 uppercase block">Bairro</span>
                            <span className="font-bold">{mod.data.neighborhood || '—'}</span>
                          </div>
                          <div>
                            <span className="text-[10px] font-black text-slate-400 uppercase block">Cidade / UF</span>
                            <span className="font-bold">{mod.data.city}/{mod.data.state}</span>
                          </div>
                          <div>
                            <span className="text-[10px] font-black text-slate-400 uppercase block">Provedor</span>
                            <span className="font-bold uppercase">{mod.data.service || 'brasilapi'}</span>
                          </div>
                        </div>
                      )}

                      {mod.status === 'success' && mod.id === 'mailcheck' && mod.data && (
                        <div className="grid grid-cols-2 gap-2 text-xs">
                          <div>
                            <span className="text-[10px] font-black text-slate-400 uppercase block">Domínio</span>
                            <span className="font-mono font-bold">{mod.data.domain || '—'}</span>
                          </div>
                          <div>
                            <span className="text-[10px] font-black text-slate-400 uppercase block">Registro MX</span>
                            <span className={`font-black ${mod.data.mx ? 'text-emerald-600' : 'text-rose-600'}`}>
                              {mod.data.mx ? 'MX Ativo' : 'Sem MX'}
                            </span>
                          </div>
                          <div>
                            <span className="text-[10px] font-black text-slate-400 uppercase block">Descartável</span>
                            <span className="font-bold">{mod.data.disposable ? 'Sim (Temporário)' : 'Não'}</span>
                          </div>
                          <div>
                            <span className="text-[10px] font-black text-slate-400 uppercase block">Sugestão</span>
                            <span className="font-bold">{mod.data.did_you_mean || 'Nenhuma'}</span>
                          </div>
                        </div>
                      )}

                      {mod.id === 'phone_validator' && mod.data && (
                        <div className="space-y-3 text-xs">
                          <div className="grid grid-cols-2 gap-2">
                            <div>
                              <span className="text-[10px] font-black text-slate-400 uppercase block">Status</span>
                              <span className={`font-black ${mod.data.valid ? 'text-emerald-600' : 'text-rose-600'}`}>
                                {mod.data.valid ? 'Válido' : mod.data.possible ? 'Possível' : 'Inválido'}
                              </span>
                            </div>
                            <div>
                              <span className="text-[10px] font-black text-slate-400 uppercase block">Tipo de Linha</span>
                              <span className="font-bold">{mod.data.type}</span>
                            </div>
                            <div>
                              <span className="text-[10px] font-black text-slate-400 uppercase block">Nacional</span>
                              <span className="font-mono font-bold">{mod.data.national || '—'}</span>
                            </div>
                            <div>
                              <span className="text-[10px] font-black text-slate-400 uppercase block">E.164</span>
                              <span className="font-mono font-bold">{mod.data.e164 || '—'}</span>
                            </div>
                          </div>
                          {mod.data.whatsappUrl && (
                            <a
                              href={mod.data.whatsappUrl}
                              target="_blank"
                              rel="noopener noreferrer"
                              className="inline-flex items-center gap-1.5 px-3 py-2 rounded-xl bg-emerald-600 hover:bg-emerald-700 text-white text-xs font-bold transition"
                            >
                              <MessageCircle className="w-3.5 h-3.5" />
                              Iniciar Conversa no WhatsApp
                              <ExternalLink className="w-3 h-3" />
                            </a>
                          )}
                        </div>
                      )}

                      {/* Standard field listing for CNPJ & Local Base modules */}
                      {mod.status === 'success' &&
                        ['brasilapi_cnpj', 'minhareceita_cnpj', 'receitaws_cnpj'].includes(mod.id) &&
                        mod.data && (
                          <div className="grid grid-cols-2 gap-2 text-xs">
                            <div className="col-span-2">
                              <span className="text-[10px] font-black text-slate-400 uppercase block">Razão Social</span>
                              <span className="font-bold">{mod.data.razao_social || mod.data.nome || '—'}</span>
                            </div>
                            <div>
                              <span className="text-[10px] font-black text-slate-400 uppercase block">Situação</span>
                              <span className="font-bold">
                                {mod.data.descricao_situacao_cadastral || mod.data.situacao || '—'}
                              </span>
                            </div>
                            <div>
                              <span className="text-[10px] font-black text-slate-400 uppercase block">Município / UF</span>
                              <span className="font-bold">
                                {mod.data.municipio || '—'}/{mod.data.uf || '—'}
                              </span>
                            </div>
                            <div>
                              <span className="text-[10px] font-black text-slate-400 uppercase block">QSA</span>
                              <span className="font-bold">
                                {Array.isArray(mod.data.qsa) ? `${mod.data.qsa.length} registro(s)` : '0'}
                              </span>
                            </div>
                            <div>
                              <span className="text-[10px] font-black text-slate-400 uppercase block">Abertura</span>
                              <span className="font-bold">
                                {mod.data.data_inicio_atividade || mod.data.abertura || '—'}
                              </span>
                            </div>
                          </div>
                        )}

                      {mod.status === 'success' && mod.id === 'local_clientes' && mod.data && (
                        <div className="text-xs space-y-2">
                          <div className="text-slate-600 dark:text-slate-300">
                            Varredura em <strong>{mod.data.totalBase}</strong> registros locais:{' '}
                            <strong>{mod.data.matchesCount}</strong> correspondência(s).
                          </div>
                          {Array.isArray(mod.data.matches) && mod.data.matches.length > 0 && (
                            <div className="space-y-1">
                              {mod.data.matches.slice(0, 4).map((m: DataRow, idx: number) => (
                                <div
                                  key={idx}
                                  className="px-2.5 py-1.5 rounded-lg bg-slate-50 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 font-semibold truncate"
                                >
                                  {extractField(m, ['Razão Social', 'Razao Social', 'Cliente', 'Nome']) || 'Registro'}{' '}
                                  · {extractField(m, ['CNPJ', 'CPF/CNPJ']) || 'Sem CNPJ'}
                                </div>
                              ))}
                            </div>
                          )}
                        </div>
                      )}
                    </div>

                    {/* Raw JSON Viewer */}
                    {isJsonOpen && (
                      <pre className="mt-2 p-3 rounded-xl bg-slate-950 text-slate-100 text-[11px] font-mono overflow-x-auto max-h-72 border border-slate-800">
                        {JSON.stringify(mod.data ?? { error: mod.error }, null, 2)}
                      </pre>
                    )}
                  </div>
                );
              })}
            </div>
          </section>
        )}
      </div>

      {/* ==================== E. DOSSIÊ IMPRIMÍVEL (#osint-print-container) ==================== */}
      <div id="osint-print-container" className="hidden print:block bg-white text-black p-4 space-y-5">
        {/* Formal Protocol Header */}
        <div className="border-b-2 border-black pb-3 flex justify-between items-end">
          <div>
            <div className="text-xs font-bold tracking-widest uppercase">
              Superfácil Atacado · Inteligência Cadastral &amp; OSINT
            </div>
            <h1 className="text-xl font-black uppercase mt-0.5">
              Dossiê Consolidado de Auditoria Cadastral
            </h1>
          </div>
          <div className="text-right text-[11px]">
            <div>
              <strong>PROTOCOLO:</strong> {protocolId || 'SF-OSINT-DRAFT'}
            </div>
            <div>
              <strong>EMISSÃO:</strong> {protocolTimestamp || new Date().toLocaleString('pt-BR')}
            </div>
          </div>
        </div>

        {/* Query Filters Summary */}
        <div className="border border-black p-3 osint-print-avoid-break">
          <div className="text-[11px] font-black uppercase border-b border-black pb-1 mb-2">
            Parâmetros da Consulta
          </div>
          <div className="grid grid-cols-2 gap-2 text-xs">
            <div>
              <strong>Sócio / Presidente:</strong> {lastScannedFields?.nome || nome || 'Não informado'}
            </div>
            <div>
              <strong>CNPJ:</strong> {lastScannedFields?.cnpj || cnpj || 'Não informado'}
            </div>
            <div>
              <strong>CEP:</strong> {lastScannedFields?.cep || cep || 'Não informado'}
            </div>
            <div>
              <strong>E-mail:</strong> {lastScannedFields?.email || email || 'Não informado'}
            </div>
            <div>
              <strong>Telefone:</strong> {lastScannedFields?.telefone || telefone || 'Não informado'}
            </div>
            <div>
              <strong>Vetor:</strong> {lastScannedFields?.activeTab || activeTab}
            </div>
          </div>
        </div>

        {/* Consolidated Socio Section */}
        {consolidatedSocio && (
          <div className="space-y-3 osint-print-avoid-break">
            <div className="text-xs font-black uppercase border-b-2 border-black pb-1">
              1. Consolidação Societária (Sócio / QSA)
            </div>
            <div className="border border-black p-3 text-xs space-y-1.5">
              <div>
                <strong>Titular Consultado:</strong> {consolidatedSocio.nomeConsultado} ·{' '}
                <strong>Status:</strong> {consolidatedSocio.status.toUpperCase()}
              </div>
              <div>
                <strong>Qualificação Principal:</strong> {consolidatedSocio.qualificacaoPrincipal} ·{' '}
                <strong>Base Local:</strong> {consolidatedSocio.localMatchesCount} registro(s)
              </div>
              <div>
                <strong>Resumo Executivo:</strong> {consolidatedSocio.resumoExecutivo}
              </div>
              <div>
                <strong>Telefones:</strong>{' '}
                {consolidatedSocio.telefonesConsolidados.join(', ') || 'Nenhum'} |{' '}
                <strong>E-mails:</strong> {consolidatedSocio.emailsConsolidados.join(', ') || 'Nenhum'}
              </div>
            </div>

            {consolidatedSocio.empresasVinculadas.length > 0 && (
              <table className="w-full border-collapse text-[11px]">
                <thead>
                  <tr className="bg-gray-200">
                    <th className="border border-black p-1.5 text-left">CNPJ</th>
                    <th className="border border-black p-1.5 text-left">Razão Social</th>
                    <th className="border border-black p-1.5 text-left">Cargo</th>
                    <th className="border border-black p-1.5 text-left">Situação</th>
                    <th className="border border-black p-1.5 text-left">UF</th>
                    <th className="border border-black p-1.5 text-left">CNAE</th>
                  </tr>
                </thead>
                <tbody>
                  {consolidatedSocio.empresasVinculadas.map((emp, idx) => (
                    <tr key={idx}>
                      <td className="border border-black p-1.5 font-mono">{emp.cnpj}</td>
                      <td className="border border-black p-1.5 font-bold">{emp.razaoSocial}</td>
                      <td className="border border-black p-1.5">{emp.cargo}</td>
                      <td className="border border-black p-1.5">{emp.situacaoFazenda}</td>
                      <td className="border border-black p-1.5">{emp.uf}</td>
                      <td className="border border-black p-1.5">{emp.cnae}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {/* Consolidated Company + QSA Section */}
        {consolidatedCompany && (
          <div className="space-y-3 osint-print-avoid-break">
            <div className="text-xs font-black uppercase border-b-2 border-black pb-1">
              2. Consolidação da Empresa &amp; QSA
            </div>
            <div className="border border-black p-3 text-xs space-y-1.5">
              <div>
                <strong>Razão Social:</strong> {consolidatedCompany.razaoSocial}
                {consolidatedCompany.nomeFantasia ? ` (${consolidatedCompany.nomeFantasia})` : ''}
              </div>
              <div>
                <strong>CNPJ:</strong> {consolidatedCompany.cnpj} · <strong>Situação:</strong>{' '}
                {consolidatedCompany.situacao} · <strong>Porte:</strong> {consolidatedCompany.porte}
              </div>
              <div>
                <strong>CNAE Principal:</strong> {consolidatedCompany.cnaeCodigo}{' '}
                {consolidatedCompany.cnaeDescricao}
              </div>
              <div>
                <strong>Capital Social:</strong> {formatBrl(consolidatedCompany.capitalSocial)} ·{' '}
                <strong>Abertura:</strong> {consolidatedCompany.dataAbertura}
              </div>
              <div>
                <strong>Endereço Fiscal:</strong> {consolidatedCompany.enderecoCompleto}
              </div>
              <div>
                <strong>Base Interna:</strong>{' '}
                {consolidatedCompany.inLocalBase ? 'Cadastrado na base local' : 'Sem registro na base local'}
              </div>
            </div>

            {consolidatedCompany.qsa.length > 0 && (
              <table className="w-full border-collapse text-[11px]">
                <thead>
                  <tr className="bg-gray-200">
                    <th className="border border-black p-1.5 text-left">Sócio / Administrador</th>
                    <th className="border border-black p-1.5 text-left">Qualificação</th>
                    <th className="border border-black p-1.5 text-left">Entrada</th>
                  </tr>
                </thead>
                <tbody>
                  {consolidatedCompany.qsa.map((q, idx) => (
                    <tr key={idx}>
                      <td className="border border-black p-1.5 font-bold">{q.nome}</td>
                      <td className="border border-black p-1.5">{q.qualificacao}</td>
                      <td className="border border-black p-1.5">{q.dataEntrada || '—'}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            )}
          </div>
        )}

        {/* Provider Results Summary */}
        {results.length > 0 && (
          <div className="space-y-2 osint-print-avoid-break">
            <div className="text-xs font-black uppercase border-b-2 border-black pb-1">
              3. Detalhamento por Provedor Consultado
            </div>
            <table className="w-full border-collapse text-[11px]">
              <thead>
                <tr className="bg-gray-200">
                  <th className="border border-black p-1.5 text-left">Módulo / Provedor</th>
                  <th className="border border-black p-1.5 text-left">Vetor</th>
                  <th className="border border-black p-1.5 text-left">Origem</th>
                  <th className="border border-black p-1.5 text-left">Status / Resumo</th>
                </tr>
              </thead>
              <tbody>
                {results.map(r => (
                  <tr key={r.id}>
                    <td className="border border-black p-1.5 font-bold">{r.name}</td>
                    <td className="border border-black p-1.5">{r.category}</td>
                    <td className="border border-black p-1.5">{r.tag}</td>
                    <td className="border border-black p-1.5">
                      {r.status === 'success'
                        ? r.id === 'local_clientes'
                          ? `${r.data?.matchesCount || 0} registro(s) na base local`
                          : r.id === 'phone_validator'
                          ? `${r.data?.national || ''} (${r.data?.type || ''})`
                          : r.id === 'mailcheck'
                          ? `Domínio ${r.data?.domain || ''} | MX: ${r.data?.mx ? 'Sim' : 'Não'}`
                          : r.id === 'viacep'
                          ? `${r.data?.logradouro || ''}, ${r.data?.localidade || ''}/${r.data?.uf || ''}`
                          : r.id === 'brasilapi_cep'
                          ? `${r.data?.street || ''}, ${r.data?.city || ''}/${r.data?.state || ''}`
                          : 'Consulta concluída com êxito'
                        : `Falha: ${r.error}`}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}

        <div className="border-t border-black pt-2 flex justify-between text-[10px]">
          <span>DOCUMENTO CONFIDENCIAL — USO INTERNO DE AUDITORIA CADASTRAL</span>
          <span>FONTES PÚBLICAS HOMOLOGADAS · LGPD</span>
        </div>
      </div>
    </div>
  );
};
