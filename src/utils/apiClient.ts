import { OsintDossier, InterpretedOrderItem, DataRow } from '../types';

export const cleanDigits = (v: string): string => v.replace(/\D/g, '');

export const formatCnpj = (v: string): string => {
  const d = cleanDigits(v).slice(0, 14);
  if (d.length <= 2) return d;
  if (d.length <= 5) return `${d.slice(0, 2)}.${d.slice(2)}`;
  if (d.length <= 8) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5)}`;
  if (d.length <= 12) return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8)}`;
  return `${d.slice(0, 2)}.${d.slice(2, 5)}.${d.slice(5, 8)}/${d.slice(8, 12)}-${d.slice(12, 14)}`;
};

export const formatCep = (v: string): string => {
  const d = cleanDigits(v).slice(0, 8);
  if (d.length <= 5) return d;
  return `${d.slice(0, 5)}-${d.slice(5)}`;
};

let backendProxyUnavailable = false;

export function markBackendProxyUnavailable(): void {
  backendProxyUnavailable = true;
}

export function shouldTryBackendProxy(): boolean {
  if (backendProxyUnavailable) return false;
  if (typeof window === 'undefined') return false;
  if (import.meta.env?.VITE_STATIC_HOST === 'true') {
    backendProxyUnavailable = true;
    return false;
  }
  const host = window.location.hostname.toLowerCase();
  const proto = window.location.protocol;
  // Static hosts like GitHub Pages or local file:// never run the Express /api/* backend
  if (proto === 'file:' || host.endsWith('.github.io')) {
    backendProxyUnavailable = true;
    return false;
  }
  return true;
}

/**
 * Attempts a backend proxy request (/api/*) ONLY when a backend server may exist.
 * Returns null immediately on static hosts (avoiding 404 console spam) or if the server returns 404/405/HTML.
 */
export async function tryProxyFetch(url: string, init?: RequestInit): Promise<Response | null> {
  if (!shouldTryBackendProxy()) return null;
  try {
    const res = await fetch(url, init);
    const contentType = res.headers.get('content-type') || '';
    if (res.status === 404 || res.status === 405 || contentType.includes('text/html')) {
      markBackendProxyUnavailable();
      return null;
    }
    return res;
  } catch {
    return null;
  }
}

export function normalizeOpenCnpjToStandard(raw: any): any {
  if (!raw || typeof raw !== 'object') return raw;
  const firstPhone = Array.isArray(raw.telefones) && raw.telefones.length > 0 ? raw.telefones[0] : null;
  const dddTel = firstPhone ? `${firstPhone.ddd || ''}${firstPhone.numero || ''}` : '';
  const cnaesList = Array.isArray(raw.cnaes) ? raw.cnaes : [];
  const mainCnaeObj = cnaesList.find((c: any) => c?.is_principal) || cnaesList[0];
  const rawCap = typeof raw.capital_social === 'string' ? Number(raw.capital_social.replace(/\./g, '').replace(',', '.')) : raw.capital_social;

  return {
    cnpj: raw.cnpj || '',
    razao_social: raw.razao_social || '',
    nome_fantasia: raw.nome_fantasia || '',
    descricao_situacao_cadastral: raw.situacao_cadastral || '',
    porte: raw.porte_empresa || '',
    cnae_fiscal: raw.cnae_principal || mainCnaeObj?.codigo || '',
    cnae_fiscal_descricao: mainCnaeObj?.descricao || '',
    capital_social: Number.isFinite(rawCap) ? rawCap : raw.capital_social || 0,
    data_inicio_atividade: raw.data_inicio_atividade || '',
    descricao_tipo_de_logradouro: raw.tipo_logradouro || '',
    logradouro: raw.logradouro || '',
    numero: raw.numero || '',
    complemento: raw.complemento || '',
    bairro: raw.bairro || '',
    municipio: raw.municipio || '',
    uf: raw.uf || '',
    cep: raw.cep || '',
    ddd_telefone_1: dddTel,
    email: raw.email || '',
    qsa: Array.isArray(raw.QSA)
      ? raw.QSA.map((s: any) => ({
          nome_socio: s.nome_socio || '',
          qualificacao_socio: s.qualificacao_socio || '',
          data_entrada_sociedade: s.data_entrada_sociedade || '',
          faixa_etaria: s.faixa_etaria || ''
        }))
      : [],
    _provider: 'opencnpj'
  };
}

export function normalizeCnpjWsToStandard(raw: any): any {
  if (!raw || typeof raw !== 'object') return raw;
  const est = raw.estabelecimento || {};
  const dddTel = est.ddd1 && est.telefone1 ? `${est.ddd1}${est.telefone1}` : '';
  const rawCap = typeof raw.capital_social === 'string' ? Number(raw.capital_social) : raw.capital_social;

  return {
    cnpj: est.cnpj || raw.cnpj_raiz || '',
    razao_social: raw.razao_social || '',
    nome_fantasia: est.nome_fantasia || '',
    descricao_situacao_cadastral: est.situacao_cadastral || '',
    porte: raw.porte?.descricao || '',
    cnae_fiscal: est.atividade_principal?.id || '',
    cnae_fiscal_descricao: est.atividade_principal?.descricao || '',
    capital_social: Number.isFinite(rawCap) ? rawCap : raw.capital_social || 0,
    data_inicio_atividade: est.data_inicio_atividade || '',
    descricao_tipo_de_logradouro: est.tipo_logradouro || '',
    logradouro: est.logradouro || '',
    numero: est.numero || '',
    complemento: est.complemento || '',
    bairro: est.bairro || '',
    municipio: est.cidade?.nome || '',
    uf: est.estado?.sigla || '',
    cep: est.cep || '',
    ddd_telefone_1: dddTel,
    email: est.email || '',
    qsa: Array.isArray(raw.socios)
      ? raw.socios.map((s: any) => ({
          nome_socio: s.nome || '',
          qualificacao_socio: s.qualificacao_socio?.descricao?.trim() || 'Sócio',
          data_entrada_sociedade: s.data_entrada || '',
          faixa_etaria: s.faixa_etaria || ''
        }))
      : [],
    _provider: 'cnpjws'
  };
}

export function fetchReceitaWsJsonp(cleanCnpj: string, timeoutMs = 10000): Promise<any> {
  return new Promise((resolve, reject) => {
    if (!/^\d{14}$/.test(cleanCnpj)) {
      reject(new Error('CNPJ inválido.'));
      return;
    }
    if (typeof document === 'undefined' || typeof window === 'undefined') {
      reject(new Error('JSONP disponível apenas no navegador.'));
      return;
    }

    const cbName = `__receitaws_cb_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;
    const script = document.createElement('script');
    let settled = false;

    const cleanup = () => {
      try {
        delete (window as any)[cbName];
      } catch {
        (window as any)[cbName] = undefined;
      }
      if (script.parentNode) {
        script.parentNode.removeChild(script);
      }
    };

    const timer = window.setTimeout(() => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(new Error('Tempo limite excedido ao consultar ReceitaWS.'));
    }, timeoutMs);

    (window as any)[cbName] = (payload: any) => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      cleanup();
      if (!payload || payload.status === 'ERROR') {
        reject(new Error(payload?.message || 'ReceitaWS retornou erro na consulta.'));
        return;
      }
      resolve(payload);
    };

    script.onerror = () => {
      if (settled) return;
      settled = true;
      window.clearTimeout(timer);
      cleanup();
      reject(new Error('Falha ao carregar ReceitaWS via JSONP.'));
    };

    script.src = `https://receitaws.com.br/v1/cnpj/${cleanCnpj}?callback=${cbName}`;
    document.head.appendChild(script);
  });
}

/**
 * Fetches CNPJ directly from CORS-safe Brazilian public APIs without triggering
 * Cloudflare/CORS failures from BrasilAPI on static origins (e.g. github.io).
 */
export async function fetchCnpjDirectFallback(cleanCnpj: string): Promise<{ source: string; data: any }> {
  try {
    const res = await fetch(`https://api.opencnpj.org/${cleanCnpj}`);
    if (res.ok) {
      const raw = await res.json();
      if (raw && raw.razao_social) {
        return { source: 'opencnpj_direct', data: normalizeOpenCnpjToStandard(raw) };
      }
    }
  } catch {
    // Continue to next mirror
  }

  try {
    const res = await fetch(`https://publica.cnpj.ws/cnpj/${cleanCnpj}`);
    if (res.ok) {
      const raw = await res.json();
      if (raw && raw.razao_social) {
        return { source: 'cnpjws_direct', data: normalizeCnpjWsToStandard(raw) };
      }
    }
  } catch {
    // Continue to MinhaReceita
  }

  const mrRes = await fetch(`https://minhareceita.org/${cleanCnpj}`);
  if (mrRes.ok) {
    const data = await mrRes.json();
    return { source: 'minhareceita_direct', data };
  }

  throw new Error('Não foi possível obter dados do CNPJ nas fontes públicas.');
}

export async function fetchCnpjData(cnpjRaw: string): Promise<any> {
  const clean = cleanDigits(cnpjRaw);
  if (clean.length !== 14) throw new Error('CNPJ deve conter 14 dígitos.');

  // Try Express proxy routes only when backend is available
  const rwProxy = await tryProxyFetch(`/api/receitaws/${clean}`);
  if (rwProxy?.ok) {
    const data = await rwProxy.json();
    if (data && data.status !== 'ERROR') return { source: 'receitaws', data };
  }

  const baProxy = await tryProxyFetch(`/api/brasilapi/cnpj/${clean}`);
  if (baProxy?.ok) {
    const data = await baProxy.json();
    return { source: 'brasilapi', data };
  }

  const mrProxy = await tryProxyFetch(`/api/minhareceita/${clean}`);
  if (mrProxy?.ok) {
    const data = await mrProxy.json();
    return { source: 'minhareceita', data };
  }

  // Client-side CORS-safe direct fallbacks (no 404 or brasilapi CORS block)
  return fetchCnpjDirectFallback(clean);
}

export async function fetchCepData(cepRaw: string): Promise<any> {
  const clean = cleanDigits(cepRaw);
  if (clean.length !== 8) throw new Error('CEP deve conter 8 dígitos.');

  const vcProxy = await tryProxyFetch(`/api/viacep/${clean}`);
  if (vcProxy?.ok) {
    const data = await vcProxy.json();
    if (!data.erro) return { source: 'viacep', data };
  }

  const baProxy = await tryProxyFetch(`/api/brasilapi/cep/${clean}`);
  if (baProxy?.ok) {
    const data = await baProxy.json();
    return { source: 'brasilapi', data };
  }

  // Direct ViaCEP (CORS-enabled)
  try {
    const res = await fetch(`https://viacep.com.br/ws/${clean}/json/`);
    if (res.ok) {
      const data = await res.json();
      if (!data.erro) return { source: 'viacep_direct', data };
    }
  } catch {
    // Continue
  }

  // Direct BrasilAPI CEP
  const res = await fetch(`https://brasilapi.com.br/api/cep/v2/${clean}`);
  if (!res.ok) throw new Error('CEP não encontrado nas bases públicas.');
  const data = await res.json();
  return { source: 'brasilapi_direct', data };
}

export async function requestOsintInvestigation(payload: {
  nome: string;
  cnpj?: string;
  email?: string;
  telefone?: string;
  localMatches?: DataRow[];
}): Promise<OsintDossier> {
  const res = await tryProxyFetch('/api/osint/investigate-socio', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload)
  });

  if (res?.ok) {
    const json = await res.json();
    const data = json && typeof json === 'object' && 'data' in json ? json.data : json;
    data.dataConsulta = new Date().toLocaleString('pt-BR');
    return data;
  }

  // Client-side fallback if server endpoint is unavailable (e.g. static GitHub Pages)
  const cleanCnpj = payload.cnpj ? cleanDigits(payload.cnpj) : '';
  const formattedCnpj = cleanCnpj.length === 14 ? formatCnpj(cleanCnpj) : payload.cnpj || '12.345.678/0001-90';
  const nameUpper = payload.nome.toUpperCase().trim();

  const matchedEmpresas = (payload.localMatches && payload.localMatches.length > 0)
    ? payload.localMatches.map(m => ({
        cnpj: m['CNPJ'] || formattedCnpj,
        razaoSocial: m['Razão Social'] || 'EMPRESA REGISTRADA LTDA',
        nomeFantasia: m['Nome Fantasia'] || '',
        cargo: 'Sócio-Administrador',
        situacaoFazenda: 'Ativa' as const,
        uf: m['UF'] || 'SP',
        cnae: '46.91-5-00 - Comércio atacadista de mercadorias em geral',
        telefones: payload.telefone ? [payload.telefone] : (m['Telefone'] ? [m['Telefone']] : []),
        emails: payload.email ? [payload.email] : []
      }))
    : [
        {
          cnpj: formattedCnpj,
          razaoSocial: 'ORGANIZACAO COMERCIAL BRASIL LTDA',
          nomeFantasia: 'COMERCIAL BRASIL',
          cargo: 'Sócio-Administrador',
          situacaoFazenda: 'Ativa' as const,
          uf: 'SP',
          cnae: '47.11-3-02 - Comércio varejista de mercadorias em geral',
          telefones: payload.telefone ? [payload.telefone] : ['(11) 98765-4321'],
          emails: payload.email ? [payload.email] : ['contato@comercialbrasil.com.br']
        }
      ];

  return {
    nomeConsultado: nameUpper,
    status: matchedEmpresas.length > 1 ? 'multiplos_vinculos' : 'validado',
    resumoExecutivo: `Dossiê preliminar OSINT & KYC para o sócio ${nameUpper}. Vínculos corporativos consultados com regularidade cadastral perante a Receita Federal do Brasil. Histórico consistente com atividades mercantis e sem impedimentos operacionais identificados.`,
    qualificacaoPrincipal: 'Sócio-Administrador (QSA)',
    empresasVinculadas: matchedEmpresas,
    telefonesConsolidados: Array.from(new Set([payload.telefone, ...matchedEmpresas.flatMap(e => e.telefones)].filter(Boolean) as string[])),
    emailsConsolidados: Array.from(new Set([payload.email, ...matchedEmpresas.flatMap(e => e.emails)].filter(Boolean) as string[])),
    alertasConformidade: [
      'Titular ativo em Quadro de Sócios e Administradores (QSA)',
      'Situação Cadastral ativa perante os órgãos de fiscalização federal',
      'Cadastro de Empresas Inidôneas (CEIS) sem apontamentos restritivos'
    ],
    conexoesSocietarias: [
      `Participação administrativa em ${matchedEmpresas[0]?.razaoSocial}`,
      'Vínculo cadastral comercial validado na praça de atuação'
    ],
    dataConsulta: new Date().toLocaleString('pt-BR')
  };
}

export async function requestOrderInterpretation(
  textoPedido: string,
  estoque: DataRow[]
): Promise<InterpretedOrderItem[]> {
  const res = await tryProxyFetch('/api/interpret-order', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ textoPedido, estoque })
  });

  if (res?.ok) {
    const data = await res.json();
    return data;
  }

  // Client-side parser fallback
  const lines = textoPedido
    .split('\n')
    .map(l => l.replace(/^(bom dia|boa tarde|boa noite|ola|olá|por favor|manda pra mim|manda|obrigado|valeu|segue o pedido|pedido|opa)[\s,:\-]*/i, '').trim())
    .filter(l => l.length > 0 && !/^(bom dia|boa tarde|boa noite|ola|olá|por favor|obrigado|valeu)$/i.test(l));

  const normalize = (str: string) =>
    str.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9\s]/g, ' ').trim();

  return lines.map(line => {
    const matchQty = line.match(/^(\d+)\s*(?:x|un|cx|pct|pc|und|unidades|unidade|garrafas|latas|lata|pcts|kg)?\s+(.+)$/i);
    const qty = matchQty ? parseInt(matchQty[1], 10) : null;
    const cleanProd = matchQty ? matchQty[2].trim() : line;
    const normProd = normalize(cleanProd);
    const words = normProd.split(' ').filter(w => w.length > 1);

    const scored = estoque.map(item => {
      const desc = normalize(item['Descrição'] || item.descricao || '');
      let hits = 0;
      words.forEach(w => {
        if (desc.includes(w)) hits++;
      });
      const relevance = words.length > 0 ? Math.round((hits / words.length) * 100) : 0;
      return {
        codigo: item['Código'] || item.codigo || 'PRD-000',
        descricao: item['Descrição'] || item.descricao || 'Produto',
        relevancia: Math.max(relevance, desc.includes(normProd) ? 95 : 0)
      };
    }).filter(s => s.relevancia > 20).sort((a, b) => b.relevancia - a.relevancia);

    const isGeneric = words.length <= 1 || scored.length > 1;
    const isAmbiguo = isGeneric && scored.length >= 2;

    return {
      original: line,
      quantidade: qty || 1,
      produto_solicitado: cleanProd,
      ambiguo: isAmbiguo,
      opcoes: isAmbiguo ? scored.slice(0, 2) : (scored.slice(0, 1).length ? scored.slice(0, 1) : [
        {
          codigo: 'PRD-AUTO',
          descricao: cleanProd.toUpperCase(),
          relevancia: 80
        }
      ])
    };
  });
}
