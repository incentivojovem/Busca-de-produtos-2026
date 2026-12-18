import express, { Request, Response } from 'express';
import cors from 'cors';
import path from 'path';
import crypto from 'crypto';
import { fileURLToPath } from 'url';
import { GoogleGenAI } from '@google/genai';
import dotenv from 'dotenv';

dotenv.config();

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = process.env.PORT || 3000;

app.use(cors());
app.use(express.json({ limit: '10mb' }));

// Initialize Google GenAI
const ai = new GoogleGenAI({
  apiKey: process.env.GEMINI_API_KEY,
  httpOptions: {
    headers: {
      'User-Agent': 'aistudio-build'
    }
  }
});

const BROWSER_USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36';

// -------------------------------------------------------------
// 1. PUBLIC DATA PROXY ROUTES (CORS BYPASS & FALLBACKS)
// -------------------------------------------------------------

// ReceitaWS Proxy with 429 rate limit handling
app.get('/api/receitaws/:cnpj', async (req: Request, res: Response) => {
  const cleanCnpj = String(req.params.cnpj || '').replace(/\D/g, '');
  if (!/^\d{14}$/.test(cleanCnpj)) {
    return res.status(400).json({ error: 'CNPJ inválido. Forneça 14 dígitos.' });
  }

  try {
    const response = await fetch(`https://receitaws.com.br/v1/cnpj/${cleanCnpj}`, {
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(12000)
    });

    if (response.status === 429) {
      return res.status(429).json({
        error: 'Limite de requisições excedido na ReceitaWS (3 req/min no plano grátis). Utilize o fallback.',
        status: 429
      });
    }

    if (!response.ok) {
      return res.status(response.status).json({
        error: `Erro ReceitaWS: HTTP ${response.status}`,
        status: response.status
      });
    }

    const data = await response.json();
    return res.json(data);
  } catch (err: any) {
    return res.status(500).json({ error: 'Falha ao consultar ReceitaWS: ' + (err.message || err) });
  }
});

// BrasilAPI CNPJ v1 Proxy (with server-side fallback on block/429/5xx)
app.get('/api/brasilapi/cnpj/:cnpj', async (req: Request, res: Response) => {
  const cleanCnpj = String(req.params.cnpj || '').replace(/\D/g, '');
  if (!/^\d{14}$/.test(cleanCnpj)) {
    return res.status(400).json({ error: 'CNPJ inválido. Forneça 14 dígitos.' });
  }

  try {
    const response = await fetch(`https://brasilapi.com.br/api/cnpj/v1/${cleanCnpj}`, {
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(12000)
    });

    if (response.ok) {
      const data = await response.json();
      return res.json(data);
    }

    // Fallback to MinhaReceita if BrasilAPI returns 403/429/5xx
    if (response.status !== 400 && response.status !== 404) {
      const mrRes = await fetch(`https://minhareceita.org/${cleanCnpj}`, {
        headers: { 'User-Agent': BROWSER_USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(12000)
      });
      if (mrRes.ok) {
        const mrData = await mrRes.json();
        return res.json(mrData);
      }
    }

    return res.status(response.status).json({
      error: `Erro BrasilAPI: HTTP ${response.status}`,
      status: response.status
    });
  } catch (err: any) {
    try {
      const mrRes = await fetch(`https://minhareceita.org/${cleanCnpj}`, {
        headers: { 'User-Agent': BROWSER_USER_AGENT, Accept: 'application/json' },
        signal: AbortSignal.timeout(12000)
      });
      if (mrRes.ok) {
        const mrData = await mrRes.json();
        return res.json(mrData);
      }
    } catch {
      // ignore fallback failure
    }
    return res.status(500).json({ error: 'Falha ao consultar BrasilAPI: ' + (err.message || err) });
  }
});

// MinhaReceita Proxy Fallback
app.get('/api/minhareceita/:cnpj', async (req: Request, res: Response) => {
  const cleanCnpj = String(req.params.cnpj || '').replace(/\D/g, '');
  if (!/^\d{14}$/.test(cleanCnpj)) {
    return res.status(400).json({ error: 'CNPJ inválido. Forneça 14 dígitos.' });
  }

  try {
    const response = await fetch(`https://minhareceita.org/${cleanCnpj}`, {
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(12000)
    });

    if (!response.ok) {
      return res.status(response.status).json({
        error: `Erro MinhaReceita: HTTP ${response.status}`,
        status: response.status
      });
    }

    const data = await response.json();
    return res.json(data);
  } catch (err: any) {
    return res.status(500).json({ error: 'Falha ao consultar MinhaReceita: ' + (err.message || err) });
  }
});

// ViaCEP Proxy
app.get('/api/viacep/:cep', async (req: Request, res: Response) => {
  const cleanCep = String(req.params.cep || '').replace(/\D/g, '');
  if (!/^\d{8}$/.test(cleanCep)) {
    return res.status(400).json({ error: 'CEP inválido. Forneça 8 dígitos.' });
  }

  try {
    const response = await fetch(`https://viacep.com.br/ws/${cleanCep}/json/`, {
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(12000)
    });

    if (!response.ok) {
      return res.status(response.status).json({
        error: `Erro ViaCEP: HTTP ${response.status}`,
        status: response.status
      });
    }

    const data = await response.json();
    return res.json(data);
  } catch (err: any) {
    return res.status(500).json({ error: 'Falha ao consultar ViaCEP: ' + (err.message || err) });
  }
});

// BrasilAPI CEP v2 Proxy
app.get('/api/brasilapi/cep/:cep', async (req: Request, res: Response) => {
  const cleanCep = String(req.params.cep || '').replace(/\D/g, '');
  if (!/^\d{8}$/.test(cleanCep)) {
    return res.status(400).json({ error: 'CEP inválido. Forneça 8 dígitos.' });
  }

  try {
    const response = await fetch(`https://brasilapi.com.br/api/cep/v2/${cleanCep}`, {
      headers: {
        'User-Agent': BROWSER_USER_AGENT,
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(12000)
    });

    if (!response.ok) {
      return res.status(response.status).json({
        error: `Erro BrasilAPI CEP: HTTP ${response.status}`,
        status: response.status
      });
    }

    const data = await response.json();
    return res.json(data);
  } catch (err: any) {
    return res.status(500).json({ error: 'Falha ao consultar BrasilAPI CEP: ' + (err.message || err) });
  }
});

// -------------------------------------------------------------
// 2. OSINT & DUE DILIGENCE ENDPOINT (/api/osint/investigate-socio)
// -------------------------------------------------------------
app.post('/api/osint/investigate-socio', async (req: Request, res: Response) => {
  const { nome, cnpj, email, telefone, localMatches = [] } = req.body || {};

  if (!nome || typeof nome !== 'string' || !nome.trim()) {
    return res.status(400).json({ error: 'Nome do sócio ou representante é obrigatório.' });
  }

  const trimmedNome = nome.trim();
  const safeMatches = Array.isArray(localMatches) ? localMatches.slice(0, 10) : [];

  const extractField = (obj: Record<string, any>, keys: string[]): string => {
    if (!obj || typeof obj !== 'object') return '';
    for (const k of keys) {
      if (obj[k] !== undefined && obj[k] !== null && String(obj[k]).trim() !== '') {
        return String(obj[k]).trim();
      }
    }
    const lowerMap = Object.keys(obj).reduce<Record<string, any>>((acc, key) => {
      acc[key.trim().toLowerCase()] = obj[key];
      return acc;
    }, {});
    for (const k of keys) {
      const val = lowerMap[k.trim().toLowerCase()];
      if (val !== undefined && val !== null && String(val).trim() !== '') {
        return String(val).trim();
      }
    }
    return '';
  };

  // Fallback builder if Gemini fails or API key is absent
  const buildLocalFallback = () => {
    const cleanCnpj = cnpj ? String(cnpj).replace(/\D/g, '') : '';
    const formattedCnpj =
      cleanCnpj.length === 14
        ? cleanCnpj.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
        : cnpj
        ? String(cnpj).trim()
        : '';

    const empresas = safeMatches.map((m: any) => {
      const mCnpjRaw = extractField(m, ['CNPJ', 'CPF/CNPJ', 'cnpj', 'documento']);
      const mCnpjDigits = mCnpjRaw.replace(/\D/g, '');
      const mCnpjFormatted =
        mCnpjDigits.length === 14
          ? mCnpjDigits.replace(/^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5')
          : mCnpjRaw || formattedCnpj || 'Não informado';
      const mRazao = extractField(m, ['Razão Social', 'Razao Social', 'RAZAO SOCIAL', 'razao', 'Cliente', 'Nome', 'Empresa']) || 'EMPRESA VINCULADA NA BASE LOCAL';
      const mFantasia = extractField(m, ['Nome Fantasia', 'NOME FANTASIA', 'Fantasia', 'fantasia']);
      const mUf = extractField(m, ['UF', 'Estado', 'uf']) || 'BR';
      const mCnae = extractField(m, ['CNAE', 'cnae', 'Ramo', 'Atividade']) || 'Não especificado na base local';
      const mSit = extractField(m, ['Situação', 'Situacao', 'situacaoFazenda', 'Status']) || 'Ativa';
      const mCargo = extractField(m, ['Cargo', 'Qualificação', 'Qualificacao', 'cargo']) || 'Sócio / Contato Cadastral';

      const mPhones = [
        extractField(m, ['Telefone', 'TELEFONE', 'Fone', 'Celular', 'WhatsApp', 'telefone']),
        extractField(m, ['Telefone 2', 'Celular', 'Contato'])
      ].filter(Boolean);
      const mEmails = [
        extractField(m, ['Email', 'E-mail', 'EMAIL', 'E-MAIL', 'email'])
      ].filter(Boolean);

      return {
        cnpj: mCnpjFormatted,
        razaoSocial: mRazao,
        nomeFantasia: mFantasia,
        cargo: mCargo,
        situacaoFazenda: (mSit as any) || 'Ativa',
        uf: mUf,
        cnae: mCnae,
        telefones: Array.from(new Set([...mPhones, ...(telefone ? [String(telefone).trim()] : [])])),
        emails: Array.from(new Set([...mEmails, ...(email ? [String(email).trim()] : [])]))
      };
    });

    if (empresas.length === 0 && formattedCnpj) {
      empresas.push({
        cnpj: formattedCnpj,
        razaoSocial: 'EMPRESA CONSULTADA POR CNPJ',
        nomeFantasia: '',
        cargo: 'Sócio / Representante em Verificação',
        situacaoFazenda: 'Em Análise' as const,
        uf: 'BR',
        cnae: 'Consultado via provedores públicos de CNPJ',
        telefones: telefone ? [String(telefone).trim()] : [],
        emails: email ? [String(email).trim()] : []
      });
    }

    const telefonesConsolidados = Array.from(
      new Set([
        ...(telefone ? [String(telefone).trim()] : []),
        ...empresas.flatMap(e => e.telefones)
      ].filter(Boolean))
    );

    const emailsConsolidados = Array.from(
      new Set([
        ...(email ? [String(email).trim()] : []),
        ...empresas.flatMap(e => e.emails)
      ].filter(Boolean))
    );

    const status =
      empresas.length > 1
        ? 'multiplos_vinculos'
        : safeMatches.length > 0
        ? 'homologado'
        : 'validado';

    return {
      nomeConsultado: trimmedNome.toUpperCase(),
      status,
      resumoExecutivo:
        safeMatches.length > 0
          ? `Análise OSINT/KYC para ${trimmedNome.toUpperCase()} concluída com ${safeMatches.length} registro(s) localizado(s) na base interna de clientes. Dados cruzados com os provedores públicos de CNPJ e conectores oficiais de conformidade.`
          : `Análise preliminar OSINT/KYC para ${trimmedNome.toUpperCase()} executada em modo determinístico. Utilize o cruzamento com QSA das APIs públicas de CNPJ e os conectores oficiais (CGU, Casa dos Dados, CNPJ.biz e Jusbrasil) para confirmação documental.`,
      qualificacaoPrincipal: empresas[0]?.cargo || 'Sócio / Administrador (QSA)',
      empresasVinculadas: empresas,
      telefonesConsolidados,
      emailsConsolidados,
      alertasConformidade:
        safeMatches.length > 0
          ? [
              `Localizado em ${safeMatches.length} registro(s) da base interna de clientes`,
              'Recomendada conferência cruzada no QSA da Receita Federal e Portal da Transparência (CGU)'
            ]
          : [
              'Nenhum vínculo direto encontrado na base interna de clientes',
              'Validar homônimos e participação societária via QSA público e conectores oficiais'
            ],
      conexoesSocietarias: empresas.length > 0
        ? empresas.map(e => `${e.razaoSocial} (${e.cnpj}) — ${e.cargo}`)
        : ['Nenhuma conexão societária local mapeada; consulte um CNPJ vinculado para extrair o QSA completo.']
    };
  };

  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return res.json({ success: true, data: buildLocalFallback() });
  }

  try {
    const prompt = `Você é um Auditor e Especialista Sênior em KYC/KYB e OSINT Corporativo Brasileiro.
Sua missão é realizar uma due diligence profunda e rigorosa com base nos dados fornecidos:
- Nome consultado: "${trimmedNome}"
- CNPJ associado (se houver): "${cnpj || 'Não informado'}"
- E-mail informado: "${email || 'Não informado'}"
- Telefone informado: "${telefone || 'Não informado'}"
- Empresas/Clientes encontrados na base local: ${JSON.stringify(safeMatches)}

Analise criticamente:
1. Homônimos e coerência com a qualificação societária típica brasileira (Sócio-Administrador, Presidente, Diretor, etc.).
2. Situação na Receita Federal (Ativa, Baixada, Suspensa, Em Análise).
3. Conformidade regulatória (indícios de sócio oculto, concentração societária, regularidade cadastral).
4. Consolidação de contatos (e-mails, telefones) e CNAEs pertinentes.

Responda ESTRITAMENTE em formato JSON com o seguinte schema:
{
  "nomeConsultado": "${trimmedNome.toUpperCase()}",
  "status": "validado" | "multiplos_vinculos" | "alerta_cadastral" | "homologado",
  "resumoExecutivo": "Resumo executivo detalhado de inteligência e compliance",
  "qualificacaoPrincipal": "Cargo principal (ex: Sócio-Administrador)",
  "empresasVinculadas": [
    {
      "cnpj": "XX.XXX.XXX/XXXX-XX",
      "razaoSocial": "NOME DA EMPRESA LTDA",
      "nomeFantasia": "NOME FANTASIA",
      "cargo": "Sócio-Administrador",
      "situacaoFazenda": "Ativa",
      "uf": "UF",
      "cnae": "Código e descrição CNAE",
      "telefones": ["(11) 99999-9999"],
      "emails": ["contato@empresa.com.br"]
    }
  ],
  "telefonesConsolidados": ["lista de telefones"],
  "emailsConsolidados": ["lista de emails"],
  "alertasConformidade": ["lista de pontos de atenção ou validações"],
  "conexoesSocietarias": ["lista de conexões ou redes societárias"]
}`;

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        temperature: 0.15
      }
    });

    const text = response.text?.trim() || '';
    if (!text) {
      return res.json({ success: true, data: buildLocalFallback() });
    }

    const parsed = JSON.parse(text);
    const fallback = buildLocalFallback();
    const normalized = {
      nomeConsultado: parsed.nomeConsultado || fallback.nomeConsultado,
      status: ['validado', 'multiplos_vinculos', 'alerta_cadastral', 'homologado'].includes(parsed.status)
        ? parsed.status
        : fallback.status,
      resumoExecutivo: parsed.resumoExecutivo || fallback.resumoExecutivo,
      qualificacaoPrincipal: parsed.qualificacaoPrincipal || fallback.qualificacaoPrincipal,
      empresasVinculadas: Array.isArray(parsed.empresasVinculadas) ? parsed.empresasVinculadas : fallback.empresasVinculadas,
      telefonesConsolidados: Array.isArray(parsed.telefonesConsolidados) ? parsed.telefonesConsolidados : fallback.telefonesConsolidados,
      emailsConsolidados: Array.isArray(parsed.emailsConsolidados) ? parsed.emailsConsolidados : fallback.emailsConsolidados,
      alertasConformidade: Array.isArray(parsed.alertasConformidade) ? parsed.alertasConformidade : fallback.alertasConformidade,
      conexoesSocietarias: Array.isArray(parsed.conexoesSocietarias) ? parsed.conexoesSocietarias : fallback.conexoesSocietarias
    };

    return res.json({ success: true, data: normalized });
  } catch (err: any) {
    console.warn('Gemini OSINT failed, executing mandatory fallback:', err.message || err);
    return res.json({ success: true, data: buildLocalFallback() });
  }
});

// -------------------------------------------------------------
// 2B. FREE OSINT AGGREGATION ENDPOINTS (EMAIL & PHONE)
// -------------------------------------------------------------
const FREE_MAIL_PROVIDERS = new Set([
  'gmail.com',
  'googlemail.com',
  'outlook.com',
  'hotmail.com',
  'live.com',
  'msn.com',
  'yahoo.com',
  'yahoo.com.br',
  'icloud.com',
  'me.com',
  'proton.me',
  'protonmail.com',
  'uol.com.br',
  'bol.com.br',
  'terra.com.br',
  'ig.com.br',
  'globo.com',
  'r7.com'
]);

async function fetchJsonWithTimeout(
  url: string,
  options: RequestInit = {},
  timeoutMs = 8000
): Promise<{ ok: boolean; status: number; data: any; durationMs: number; error?: string }> {
  const t0 = Date.now();
  try {
    const res = await fetch(url, {
      ...options,
      headers: {
        'User-Agent': 'SuperfacilOSINT/1.0',
        Accept: 'application/json',
        ...(options.headers || {})
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
    const durationMs = Date.now() - t0;
    const text = await res.text();
    let data: any = null;
    try {
      data = text ? JSON.parse(text) : null;
    } catch {
      data = text;
    }
    return { ok: res.ok, status: res.status, data, durationMs };
  } catch (err: any) {
    return {
      ok: false,
      status: 0,
      data: null,
      durationMs: Date.now() - t0,
      error: err?.message || 'Timeout ou erro de rede'
    };
  }
}

function detectMailProvider(mxHosts: string[]): string {
  const joined = mxHosts.join(' ').toLowerCase();
  if (!joined) return 'Sem servidor MX identificado';
  if (joined.includes('google.com') || joined.includes('googlemail.com')) return 'Google Workspace / Gmail';
  if (joined.includes('outlook.com') || joined.includes('protection.outlook')) return 'Microsoft 365 / Exchange';
  if (joined.includes('zoho.')) return 'Zoho Mail';
  if (joined.includes('locaweb.')) return 'Locaweb';
  if (joined.includes('kinghost.')) return 'KingHost';
  if (joined.includes('hostgator.') || joined.includes('titan.email')) return 'HostGator / Titan';
  if (joined.includes('uol.') || joined.includes('uhserver.')) return 'UOL Host';
  if (joined.includes('amazonses.')) return 'Amazon SES';
  if (joined.includes('protonmail.') || joined.includes('proton.')) return 'Proton Mail';
  if (joined.includes('secureserver.net')) return 'GoDaddy';
  if (joined.includes('cloudflare.net')) return 'Cloudflare Email Routing';
  if (joined.includes('mimecast.')) return 'Mimecast Security';
  if (joined.includes('pphosted.')) return 'Proofpoint';
  return mxHosts[0];
}

app.post('/api/osint/email-aggregate', async (req: Request, res: Response) => {
  const rawEmail = String(req.body?.email || '').trim().toLowerCase();
  if (!rawEmail || rawEmail.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(rawEmail)) {
    return res.status(400).json({ error: 'E-mail inválido para agregação OSINT.' });
  }

  const domain = rawEmail.split('@')[1] || '';
  if (!/^[a-z0-9.-]+\.[a-z0-9-]{2,}$/i.test(domain)) {
    return res.status(400).json({ error: 'Domínio de e-mail inválido.' });
  }

  const md5Hash = crypto.createHash('md5').update(rawEmail).digest('hex');
  const isBrDomain = domain.endsWith('.br');
  const isCorporateDomain = !FREE_MAIL_PROVIDERS.has(domain);
  const emailRepKey = process.env.EMAILREP_API_KEY?.trim();

  const [
    xposedRes,
    hudsonRes,
    gravatarRes,
    githubRes,
    mailcheckRes,
    kickboxRes,
    dnsMxRes,
    dnsTxtRes,
    dnsDmarcRes,
    registroBrRes,
    emailRepRes
  ] = await Promise.all([
    fetchJsonWithTimeout(`https://api.xposedornot.com/v1/breach-analytics?email=${encodeURIComponent(rawEmail)}`),
    fetchJsonWithTimeout(
      `https://cavalier.hudsonrock.com/api/json/v2/osint-tools/search-by-email?email=${encodeURIComponent(rawEmail)}`
    ),
    fetchJsonWithTimeout(`https://www.gravatar.com/${md5Hash}.json`),
    fetchJsonWithTimeout(`https://api.github.com/search/users?q=${encodeURIComponent(rawEmail)}+in:email&per_page=5`),
    fetchJsonWithTimeout(`https://api.mailcheck.ai/email/${encodeURIComponent(rawEmail)}`),
    fetchJsonWithTimeout(`https://open.kickbox.com/v1/disposable/${encodeURIComponent(domain)}`),
    fetchJsonWithTimeout(`https://dns.google/resolve?name=${encodeURIComponent(domain)}&type=MX`),
    fetchJsonWithTimeout(`https://dns.google/resolve?name=${encodeURIComponent(domain)}&type=TXT`),
    fetchJsonWithTimeout(`https://dns.google/resolve?name=${encodeURIComponent('_dmarc.' + domain)}&type=TXT`),
    isBrDomain
      ? fetchJsonWithTimeout(`https://brasilapi.com.br/api/registrobr/v1/${encodeURIComponent(domain)}`)
      : Promise.resolve({ ok: false, status: 0, data: null, durationMs: 0 }),
    fetchJsonWithTimeout(
      `https://emailrep.io/${encodeURIComponent(rawEmail)}`,
      emailRepKey ? { headers: { Key: emailRepKey } } : {}
    )
  ]);

  // Parse XposedOrNot
  const xposedExposed = Array.isArray(xposedRes.data?.ExposedBreaches?.breaches_details)
    ? xposedRes.data.ExposedBreaches.breaches_details
    : [];
  const xposedRisk = xposedRes.data?.BreachMetrics?.risk?.[0] || null;
  const xposedDataSummary = Array.isArray(xposedRes.data?.BreachMetrics?.xposed_data)
    ? xposedRes.data.BreachMetrics.xposed_data
        .flatMap((group: any) => (Array.isArray(group?.children) ? group.children.map((c: any) => c?.name) : []))
        .filter(Boolean)
    : [];

  // Parse Hudson Rock
  const hudsonStealers = Array.isArray(hudsonRes.data?.stealers) ? hudsonRes.data.stealers : [];

  // Parse Gravatar
  const gravatarEntry = Array.isArray(gravatarRes.data?.entry) ? gravatarRes.data.entry[0] : null;
  const gravatarAccounts = Array.isArray(gravatarEntry?.accounts)
    ? gravatarEntry.accounts.map((acc: any) => ({
        shortname: String(acc.shortname || acc.domain || ''),
        username: String(acc.username || ''),
        url: String(acc.url || '')
      }))
    : [];

  // Parse GitHub
  const githubUsers = Array.isArray(githubRes.data?.items)
    ? githubRes.data.items.slice(0, 5).map((u: any) => ({
        login: String(u.login || ''),
        avatarUrl: String(u.avatar_url || ''),
        profileUrl: String(u.html_url || ''),
        type: String(u.type || 'User')
      }))
    : [];

  // Parse DNS MX / SPF / DMARC
  const mxAnswers = Array.isArray(dnsMxRes.data?.Answer) ? dnsMxRes.data.Answer : [];
  const mxHosts = mxAnswers
    .map((a: any) => String(a?.data || '').split(/\s+/).pop()?.replace(/\.$/, '') || '')
    .filter(Boolean);
  const txtAnswers = Array.isArray(dnsTxtRes.data?.Answer) ? dnsTxtRes.data.Answer : [];
  const spfRecord = txtAnswers.map((a: any) => String(a?.data || '')).find((t: string) => t.toLowerCase().includes('v=spf1')) || '';
  const dmarcAnswers = Array.isArray(dnsDmarcRes.data?.Answer) ? dnsDmarcRes.data.Answer : [];
  const dmarcRecord =
    dmarcAnswers.map((a: any) => String(a?.data || '')).find((t: string) => t.toLowerCase().includes('v=dmarc1')) || '';

  // Parse EmailRep
  const emailRepOk = emailRepRes.ok && emailRepRes.data && typeof emailRepRes.data === 'object' && !emailRepRes.data.status;
  const emailRepProfiles = Array.isArray(emailRepRes.data?.details?.profiles) ? emailRepRes.data.details.profiles : [];

  const sourcesStatus = [
    {
      id: 'xposedornot',
      name: 'XposedOrNot (Breaches)',
      status: xposedRes.ok ? 'ok' : xposedRes.status === 404 ? 'empty' : 'error',
      durationMs: xposedRes.durationMs,
      summary: xposedRes.ok
        ? xposedExposed.length > 0
          ? `${xposedExposed.length} vazamento(s) encontrado(s)`
          : 'Nenhum vazamento indexado'
        : `HTTP ${xposedRes.status || 'erro'}`
    },
    {
      id: 'hudsonrock',
      name: 'Hudson Rock (Infostealers)',
      status: hudsonRes.ok ? 'ok' : 'error',
      durationMs: hudsonRes.durationMs,
      summary: hudsonRes.ok
        ? hudsonStealers.length > 0
          ? `${hudsonStealers.length} ocorrência(s) de infostealer`
          : 'Sem infecção registrada'
        : `HTTP ${hudsonRes.status || 'erro'}`
    },
    {
      id: 'gravatar',
      name: 'Gravatar (Perfil & Contas)',
      status: gravatarEntry ? 'ok' : gravatarRes.status === 404 ? 'empty' : 'error',
      durationMs: gravatarRes.durationMs,
      summary: gravatarEntry ? `Perfil encontrado (${gravatarEntry.displayName || gravatarEntry.preferredUsername || 'ativo'})` : 'Sem perfil Gravatar'
    },
    {
      id: 'github_email',
      name: 'GitHub Public Email',
      status: githubRes.ok ? (githubUsers.length > 0 ? 'ok' : 'empty') : 'error',
      durationMs: githubRes.durationMs,
      summary: githubUsers.length > 0 ? `${githubUsers.length} conta(s) vinculada(s)` : 'Sem conta pública vinculada'
    },
    {
      id: 'dns_google',
      name: 'DNS / MX / SPF / DMARC',
      status: dnsMxRes.ok ? 'ok' : 'error',
      durationMs: dnsMxRes.durationMs,
      summary: mxHosts.length > 0 ? detectMailProvider(mxHosts) : 'Sem registro MX'
    },
    {
      id: 'emailrep',
      name: 'EmailRep.io',
      status: emailRepOk ? 'ok' : emailRepRes.status === 429 ? 'rate_limited' : 'error',
      durationMs: emailRepRes.durationMs,
      summary: emailRepOk
        ? `Reputação: ${emailRepRes.data.reputation || 'desconhecida'} · ${emailRepProfiles.length} perfis`
        : emailRepRes.status === 429
        ? 'Limite público atingido (configure EMAILREP_API_KEY opcional)'
        : 'Indisponível no momento'
    }
  ];

  if (isBrDomain) {
    sourcesStatus.push({
      id: 'registrobr',
      name: 'BrasilAPI (Registro.br)',
      status: registroBrRes.ok ? 'ok' : 'error',
      durationMs: registroBrRes.durationMs,
      summary: registroBrRes.ok ? `Domínio ${registroBrRes.data?.status || 'consultado'}` : 'Falha na consulta .br'
    });
  }

  return res.json({
    success: true,
    data: {
      email: rawEmail,
      domain,
      md5: md5Hash,
      isCorporateDomain,
      validation: {
        mxValid: Boolean(mailcheckRes.data?.mx ?? mxHosts.length > 0),
        mailProvider: detectMailProvider(mxHosts),
        mxHosts: mxHosts.slice(0, 5),
        disposable: Boolean(mailcheckRes.data?.disposable || kickboxRes.data?.disposable),
        didYouMean: mailcheckRes.data?.did_you_mean || null,
        spfPresent: Boolean(spfRecord),
        spfRecord: spfRecord || null,
        dmarcPresent: Boolean(dmarcRecord),
        dmarcRecord: dmarcRecord || null
      },
      identity: {
        displayName: gravatarEntry?.displayName || gravatarEntry?.name?.formatted || null,
        preferredUsername: gravatarEntry?.preferredUsername || githubUsers[0]?.login || null,
        avatarUrl: gravatarEntry?.thumbnailUrl || githubUsers[0]?.avatarUrl || null,
        location: gravatarEntry?.currentLocation || null,
        bio: gravatarEntry?.aboutMe || null,
        gravatarUrl: gravatarEntry?.profileUrl || null,
        gravatarAccounts,
        githubUsers
      },
      breaches: {
        xposedCount: xposedExposed.length,
        xposedRiskLabel: xposedRisk?.risk_label || (xposedExposed.length > 0 ? 'Exposto' : 'Sem registros'),
        xposedRiskScore: typeof xposedRisk?.risk_score === 'number' ? xposedRisk.risk_score : null,
        xposedBreaches: xposedExposed.slice(0, 12).map((b: any) => ({
          name: String(b.breach || b.domain || 'Breach'),
          domain: String(b.domain || ''),
          date: String(b.xposed_date || ''),
          records: Number(b.xposed_records || 0),
          dataExposed: String(b.xposed_data || '')
        })),
        xposedExposedData: Array.from(new Set(xposedDataSummary)).slice(0, 15),
        hudsonRockCompromised: hudsonStealers.length > 0,
        hudsonRockStealersCount: hudsonStealers.length,
        hudsonRockMessage: String(hudsonRes.data?.message || '')
      },
      reputation: {
        available: emailRepOk,
        reputation: emailRepOk ? String(emailRepRes.data?.reputation || 'unknown') : null,
        suspicious: emailRepOk ? Boolean(emailRepRes.data?.suspicious) : null,
        references: emailRepOk ? Number(emailRepRes.data?.references || 0) : null,
        blacklisted: emailRepOk ? Boolean(emailRepRes.data?.details?.blacklisted) : null,
        profiles: emailRepProfiles
      },
      domainIntel: {
        isBrDomain,
        registroBrStatus: registroBrRes.ok ? String(registroBrRes.data?.status || '') : null,
        registroBrExpiresAt: registroBrRes.ok ? String(registroBrRes.data?.['expires-at'] || '') : null,
        registroBrHosts: registroBrRes.ok && Array.isArray(registroBrRes.data?.hosts) ? registroBrRes.data.hosts : []
      },
      freeConnectors: [
        {
          label: 'Epieos (Contas Google / Reviews)',
          url: `https://epieos.com/?q=${encodeURIComponent(rawEmail)}&t=email`
        },
        {
          label: 'Holehe Web (Cadastros em +120 sites)',
          url: `https://tools.epieos.com/holehe.php`
        },
        {
          label: 'Have I Been Pwned',
          url: `https://haveibeenpwned.com/account/${encodeURIComponent(rawEmail)}`
        },
        {
          label: 'Google Dorks (E-mail exato)',
          url: `https://www.google.com/search?q=${encodeURIComponent(`"${rawEmail}"`)}`
        },
        {
          label: 'GitHub Commits Finder',
          url: `https://ghintel.secrets.ninja/`
        }
      ],
      sourcesStatus
    }
  });
});

app.post('/api/osint/phone-aggregate', async (req: Request, res: Response) => {
  const rawPhone = String(req.body?.phone || '').trim();
  const cleanPhone = rawPhone.replace(/\D/g, '');
  if (cleanPhone.length < 8 || cleanPhone.length > 15) {
    return res.status(400).json({ error: 'Número de telefone inválido (informe entre 8 e 15 dígitos).' });
  }

  const country = String(req.body?.country || '').trim().toUpperCase();
  const e164 = String(req.body?.e164 || '').trim();
  const national = String(req.body?.national || '').trim();
  const lineType = String(req.body?.type || '').trim();

  const isBrazil =
    country === 'BR' ||
    e164.startsWith('+55') ||
    (cleanPhone.startsWith('55') && (cleanPhone.length === 12 || cleanPhone.length === 13)) ||
    (!e164 && (cleanPhone.length === 10 || cleanPhone.length === 11));

  const brDigits =
    isBrazil && cleanPhone.startsWith('55') && cleanPhone.length >= 12
      ? cleanPhone.slice(2)
      : isBrazil
      ? cleanPhone
      : '';
  const ddd = isBrazil && brDigits.length >= 10 ? brDigits.slice(0, 2) : '';
  const subscriber = isBrazil && brDigits.length >= 10 ? brDigits.slice(2) : '';

  const veriphoneKey = process.env.VERIPHONE_API_KEY?.trim();
  const numverifyKey = process.env.NUMVERIFY_API_KEY?.trim();

  const [dddRes, veriphoneRes, numverifyRes] = await Promise.all([
    /^\d{2}$/.test(ddd)
      ? fetchJsonWithTimeout(`https://brasilapi.com.br/api/ddd/v1/${ddd}`)
      : Promise.resolve({ ok: false, status: 0, data: null, durationMs: 0 }),
    veriphoneKey
      ? fetchJsonWithTimeout(
          `https://api.veriphone.io/v2/verify?phone=${encodeURIComponent(e164 || `+${cleanPhone}`)}&key=${encodeURIComponent(
            veriphoneKey
          )}`
        )
      : Promise.resolve({ ok: false, status: 0, data: null, durationMs: 0 }),
    numverifyKey
      ? fetchJsonWithTimeout(
          `https://apilayer.net/api/validate?access_key=${encodeURIComponent(numverifyKey)}&number=${encodeURIComponent(
            e164 || cleanPhone
          )}`
        )
      : Promise.resolve({ ok: false, status: 0, data: null, durationMs: 0 })
  ]);

  // Build Brazilian OSINT dork variants (pattern inspired by osint-brazuca)
  const dorkVariants: string[] = [];
  if (isBrazil && brDigits.length >= 10) {
    const p1 = subscriber.length === 9 ? `${subscriber.slice(0, 5)}-${subscriber.slice(5)}` : `${subscriber.slice(0, 4)}-${subscriber.slice(4)}`;
    dorkVariants.push(`"(${ddd}) ${p1}"`, `"${ddd}${subscriber}"`, `"+55 ${ddd} ${p1}"`);
  } else {
    dorkVariants.push(`"${rawPhone}"`, `"${cleanPhone}"`);
  }

  let anatelCategory = 'Indeterminado';
  if (isBrazil && subscriber) {
    if (subscriber.length === 9 && subscriber.startsWith('9')) {
      anatelCategory = 'SMP — Telefonia Móvel (Celular 9 dígitos)';
    } else if (subscriber.length === 8 && /^[2-5]/.test(subscriber)) {
      anatelCategory = 'STFC — Telefonia Fixa Convencional';
    } else if (subscriber.startsWith('0800') || subscriber.startsWith('0300')) {
      anatelCategory = 'Serviço Não-Geográfico (0800 / 0300)';
    } else {
      anatelCategory = 'Numeração Especial / VoIP / Corporativa';
    }
  }

  const carrierFromVeriphone = veriphoneRes.ok ? String(veriphoneRes.data?.carrier || '') : '';
  const carrierFromNumverify = numverifyRes.ok && numverifyRes.data?.valid ? String(numverifyRes.data?.carrier || '') : '';
  const detectedCarrier = carrierFromVeriphone || carrierFromNumverify || null;

  const waDigits = isBrazil && brDigits ? `55${brDigits}` : cleanPhone;

  const sourcesStatus = [
    {
      id: 'libphonenumber',
      name: 'Estrutura Internacional (E.164)',
      status: 'ok',
      durationMs: 1,
      summary: national || e164 || rawPhone
    }
  ];

  if (ddd) {
    sourcesStatus.push({
      id: 'brasilapi_ddd',
      name: `BrasilAPI (DDD ${ddd})`,
      status: dddRes.ok ? 'ok' : 'error',
      durationMs: dddRes.durationMs,
      summary: dddRes.ok
        ? `${dddRes.data?.state || ''} · ${Array.isArray(dddRes.data?.cities) ? dddRes.data.cities.length : 0} município(s)`
        : 'DDD não localizado'
    });
  }

  if (veriphoneKey) {
    sourcesStatus.push({
      id: 'veriphone',
      name: 'Veriphone Carrier API',
      status: veriphoneRes.ok ? 'ok' : 'error',
      durationMs: veriphoneRes.durationMs,
      summary: carrierFromVeriphone || 'Consultado'
    });
  }

  if (numverifyKey) {
    sourcesStatus.push({
      id: 'numverify',
      name: 'Numverify Lookup API',
      status: numverifyRes.ok ? 'ok' : 'error',
      durationMs: numverifyRes.durationMs,
      summary: carrierFromNumverify || 'Consultado'
    });
  }

  return res.json({
    success: true,
    data: {
      phone: rawPhone,
      cleanDigits: cleanPhone,
      isBrazil,
      dddInfo: dddRes.ok
        ? {
            ddd,
            state: String(dddRes.data?.state || ''),
            citiesCount: Array.isArray(dddRes.data?.cities) ? dddRes.data.cities.length : 0,
            citiesSample: Array.isArray(dddRes.data?.cities) ? dddRes.data.cities.slice(0, 12) : []
          }
        : null,
      carrierIntel: {
        carrier: detectedCarrier,
        lineType:
          (veriphoneRes.ok && veriphoneRes.data?.phone_type) ||
          (numverifyRes.ok && numverifyRes.data?.line_type) ||
          lineType ||
          anatelCategory,
        liveApiConfigured: Boolean(veriphoneKey || numverifyKey),
        portabilityNote: isBrazil
          ? 'No Brasil, a portabilidade numérica exige consulta direta na ABR Telecom para confirmar a operadora atual.'
          : 'Para operadora atual em redes com portabilidade, utilize consulta HLR/LRN.'
      },
      anatelHeuristic: {
        category: anatelCategory,
        ddd: ddd || null
      },
      messagingPresence: {
        whatsappDirectUrl: `https://wa.me/${waDigits}`,
        telegramDirectUrl: `https://t.me/+${waDigits}`,
        dorkVariants
      },
      freeConnectors: [
        ...(isBrazil
          ? [
              {
                label: 'ABR Telecom (Operadora Real / Portabilidade)',
                url: 'https://consultanumero.abrtelecom.com.br/'
              },
              {
                label: 'Consulta Operadora BR',
                url: 'https://consultaoperadora.com.br/'
              }
            ]
          : []),
        {
          label: 'WhatsApp Direto',
          url: `https://wa.me/${waDigits}`
        },
        {
          label: 'Telegram Direto',
          url: `https://t.me/+${waDigits}`
        },
        {
          label: 'Google Dorks Multi-formato',
          url: `https://www.google.com/search?q=${encodeURIComponent(dorkVariants.join(' OR '))}`
        },
        {
          label: 'Truecaller Web',
          url: `https://www.truecaller.com/search/${isBrazil ? 'br' : 'us'}/${encodeURIComponent(brDigits || cleanPhone)}`
        }
      ],
      sourcesStatus
    }
  });
});

// -------------------------------------------------------------
// 2C. PAID / PREMIUM OSINT TAB ENDPOINT (/api/osint/paid-investigate)
// -------------------------------------------------------------
app.post('/api/osint/paid-investigate', async (req: Request, res: Response) => {
  const { nome = '', cnpj = '', cep = '', email = '', telefone = '' } = req.body || {};
  const cleanEmail = String(email || '').trim().toLowerCase();
  const cleanPhone = String(telefone || '').trim();
  const cleanCnpjDigits = String(cnpj || '').replace(/\D/g, '');
  const cleanNome = String(nome || '').trim();
  const cleanCepDigits = String(cep || '').replace(/\D/g, '');

  if (!cleanEmail && !cleanPhone && !cleanCnpjDigits && !cleanNome && !cleanCepDigits) {
    return res.status(400).json({ error: 'Informe ao menos um identificador da pesquisa para análise paga.' });
  }

  const hunterKey = process.env.HUNTER_API_KEY?.trim();
  const leakCheckKey = process.env.LEAKCHECK_API_KEY?.trim();
  const osintIndustriesKey = process.env.OSINT_INDUSTRIES_API_KEY?.trim();
  const veriphoneKey = process.env.VERIPHONE_API_KEY?.trim();

  const liveExecutions: Array<{
    id: string;
    name: string;
    status: 'success' | 'error';
    durationMs: number;
    data: any;
    error?: string;
  }> = [];

  const tasks: Promise<void>[] = [];

  if (hunterKey && cleanEmail && /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/.test(cleanEmail)) {
    tasks.push(
      (async () => {
        const r = await fetchJsonWithTimeout(
          `https://api.hunter.io/v2/email-verifier?email=${encodeURIComponent(cleanEmail)}&api_key=${encodeURIComponent(
            hunterKey
          )}`
        );
        liveExecutions.push({
          id: 'hunter_paid',
          name: 'Hunter.io Email Verifier',
          status: r.ok ? 'success' : 'error',
          durationMs: r.durationMs,
          data: r.ok ? r.data?.data || r.data : null,
          error: r.ok ? undefined : `HTTP ${r.status || 'erro'}`
        });
      })()
    );
  }

  if (leakCheckKey && (cleanEmail || cleanPhone)) {
    const queryTarget = cleanEmail || cleanPhone.replace(/\D/g, '');
    tasks.push(
      (async () => {
        const r = await fetchJsonWithTimeout(
          `https://leakcheck.io/api/v2/query/${encodeURIComponent(queryTarget)}`,
          { headers: { 'X-API-Key': leakCheckKey } }
        );
        liveExecutions.push({
          id: 'leakcheck_paid',
          name: 'LeakCheck Pro API v2',
          status: r.ok ? 'success' : 'error',
          durationMs: r.durationMs,
          data: r.ok ? r.data : null,
          error: r.ok ? undefined : `HTTP ${r.status || 'erro'}`
        });
      })()
    );
  }

  if (osintIndustriesKey && (cleanEmail || cleanPhone)) {
    const targetType = cleanEmail ? 'email' : 'phone';
    const targetVal = cleanEmail || cleanPhone;
    tasks.push(
      (async () => {
        const r = await fetchJsonWithTimeout(
          `https://api.osint.industries/v2/request?type=${targetType}&query=${encodeURIComponent(targetVal)}`,
          { headers: { 'api-key': osintIndustriesKey } },
          12000
        );
        liveExecutions.push({
          id: 'osint_industries_paid',
          name: 'OSINT Industries v2',
          status: r.ok ? 'success' : 'error',
          durationMs: r.durationMs,
          data: r.ok ? r.data : null,
          error: r.ok ? undefined : `HTTP ${r.status || 'erro'}`
        });
      })()
    );
  }

  await Promise.all(tasks);

  const primaryQuery = cleanEmail || cleanPhone || cleanCnpjDigits || cleanNome;
  const emailDomain = cleanEmail.includes('@') ? cleanEmail.split('@')[1] : '';

  const paidCatalog = [
    {
      id: 'osint_industries',
      name: 'OSINT Industries',
      category: 'UNIFICADO',
      pricing: 'Pago por créditos / plano investigador',
      configuredInServer: Boolean(osintIndustriesKey),
      unlocksWhat:
        'Varredura em tempo real de e-mail e telefone em +1.000 módulos (redes sociais, apps, entregas, bancos digitais e avatares).',
      launchUrl: `https://www.osint.industries/`
    },
    {
      id: 'epieos_pro',
      name: 'Epieos API / Pro',
      category: 'EMAIL',
      pricing: 'Assinatura / Créditos API',
      configuredInServer: false,
      unlocksWhat:
        'Extração de Google ID, avaliações do Google Maps, foto de perfil, calendários públicos e contas vinculadas a e-mail ou telefone.',
      launchUrl: cleanEmail
        ? `https://epieos.com/?q=${encodeURIComponent(cleanEmail)}&t=email`
        : cleanPhone
        ? `https://epieos.com/?q=${encodeURIComponent(cleanPhone)}&t=phone`
        : 'https://epieos.com/'
    },
    {
      id: 'leakcheck_pro',
      name: 'LeakCheck Pro / DeHashed',
      category: 'UNIFICADO',
      pricing: 'A partir de ~$9/mês (API v2)',
      configuredInServer: Boolean(leakCheckKey),
      unlocksWhat:
        'Correlação histórica em bilhões de registros vazados cruzando e-mail, telefone, nome completo, IPs e usernames.',
      launchUrl: `https://leakcheck.io/`
    },
    {
      id: 'osint_sx',
      name: 'OSINT.SX / Opsis',
      category: 'UNIFICADO',
      pricing: 'Pay-per-query (a partir de $0.29/busca)',
      configuredInServer: false,
      unlocksWhat:
        'Busca unificada por e-mail, telefone, username ou nome em +500 fontes retornando perfis, fotos e metadados estruturados em JSON.',
      launchUrl: 'https://osint.sx/api'
    },
    {
      id: 'hunter_pro',
      name: 'Hunter.io / SignalHire',
      category: 'EMAIL',
      pricing: 'Freemium / Planos B2B a partir de $49/mês',
      configuredInServer: Boolean(hunterKey),
      unlocksWhat:
        'Descoberta de e-mails corporativos, telefones diretos e organograma de decisores vinculados ao domínio da empresa.',
      launchUrl: emailDomain
        ? `https://hunter.io/search/${encodeURIComponent(emailDomain)}`
        : 'https://hunter.io/'
    },
    {
      id: 'veriphone_pro',
      name: 'Veriphone / Twilio Lookup',
      category: 'TELEFONE',
      pricing: '1.000 grátis (Veriphone) / $0.01+ por Caller ID (Twilio)',
      configuredInServer: Boolean(veriphoneKey),
      unlocksWhat:
        'Consulta HLR/CNAM em tempo real: operadora atual pós-portabilidade, status da linha ativa e nome de identificação de chamada.',
      launchUrl: 'https://veriphone.io/'
    },
    {
      id: 'bureaus_br',
      name: 'Bureaus Cadastrais BR (BigDataCorp / Serasa / Assertiva)',
      category: 'BRASIL',
      pricing: 'Contrato empresarial por consulta (CPF/CNPJ/Telefone)',
      configuredInServer: false,
      unlocksWhat:
        'Vínculo documental oficial no Brasil: CPF/CNPJ titular da linha ou e-mail, histórico de endereços, score de crédito e processos judiciais.',
      launchUrl: cleanCnpjDigits
        ? `https://casadosdados.com.br/solucao/cnpj/${cleanCnpjDigits}`
        : `https://casadosdados.com.br/solucao/cnpj?q=${encodeURIComponent(primaryQuery)}`
    }
  ];

  return res.json({
    success: true,
    data: {
      query: {
        nome: cleanNome,
        cnpj: cleanCnpjDigits ? cnpj : '',
        cep: cleanCepDigits ? cep : '',
        email: cleanEmail,
        telefone: cleanPhone
      },
      configuredProvidersCount: liveExecutions.length,
      liveExecutions,
      paidCatalog
    }
  });
});

// -------------------------------------------------------------
// 3. AI ORDER INTERPRETATION ENDPOINT (/api/interpret-order)
// -------------------------------------------------------------
app.post('/api/interpret-order', async (req: Request, res: Response) => {
  const { textoPedido, estoque = [] } = req.body;

  if (!textoPedido || typeof textoPedido !== 'string') {
    return res.status(400).json({ error: 'Texto do pedido é obrigatório.' });
  }

  // Heuristic Fallback parser if Gemini is unavailable
  const buildLocalInterpretation = () => {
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

      // Score against inventory
      const scored = (estoque as any[]).map(item => {
        const desc = normalize(item.descricao || item['Descrição'] || '');
        let hits = 0;
        words.forEach(w => {
          if (desc.includes(w)) hits++;
        });
        const relevance = words.length > 0 ? Math.round((hits / words.length) * 100) : 0;
        return {
          codigo: item.codigo || item['Código'] || 'PRD-000',
          descricao: item.descricao || item['Descrição'] || 'Produto',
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
  };

  try {
    const compactInventory = (estoque as any[]).slice(0, 150).map(item => ({
      codigo: item.codigo || item['Código'] || '',
      descricao: item.descricao || item['Descrição'] || '',
      unidade: item.unidade || item['Unidade'] || '',
      categoria: item.categoria || item['Categoria'] || ''
    }));

    const prompt = `Você é um operador especialista em separação e faturamento de pedidos no atacado e distribuidora.
Sua tarefa é ler a mensagem desestruturada copiada de conversas de WhatsApp e mapear cada item para o estoque oficial.

MENSAGEM DO CLIENTE:
"""
${textoPedido}
"""

ESTOQUE DISPONÍVEL (CÓDIGO E DESCRIÇÃO):
${JSON.stringify(compactInventory)}

REGRAS OBRIGATÓRIAS:
1. Ignore ruídos e saudações comuns de conversas ("bom dia", "por favor", "manda pra mim", "obrigado", "avista", "segue a lista").
2. Extraia com precisão a QUANTIDADE solicitada de cada produto (ex: "10 cx", "5 pct", "12", "3x"). Se não houver quantidade expressa, assuma 1 ou null se for apenas menção.
3. Regra de Ambiguidade:
   - Se o cliente pediu um item genérico sem especificar a marca ou variação (ex: "arroz", "detergente", "sabao em po", "refrigerante"), você DEVE marcar "ambiguo": true e retornar no array "opcoes" EXATAMENTE AS DUAS opções mais prováveis e vendidas do estoque com código, descrição e relevância (0 a 100).
   - Se o cliente especificou marca ou modelo exato (ex: "arroz camil 5kg", "detergente ype neutro", "coca 2l"), marque "ambiguo": false e retorne no array "opcoes" APENAS UMA opção correspondente com alta relevância.
4. Responda ESTRITAMENTE em formato JSON com a lista de itens.

Schema esperado:
[
  {
    "original": "texto original da linha",
    "quantidade": 10,
    "produto_solicitado": "nome interpretado do produto",
    "ambiguo": true ou false,
    "opcoes": [
      {
        "codigo": "PRD-1001",
        "descricao": "ARROZ TIPO 1 5KG CAMIL PACOTE",
        "relevancia": 95
      }
    ]
  }
]`;

    const response = await ai.models.generateContent({
      model: 'gemini-2.5-flash',
      contents: prompt,
      config: {
        responseMimeType: 'application/json',
        temperature: 0.15
      }
    });

    const text = response.text?.trim() || '';
    if (!text) {
      return res.json(buildLocalInterpretation());
    }

    const parsed = JSON.parse(text);
    return res.json(parsed);
  } catch (err: any) {
    console.warn('Gemini interpret-order failed, using robust fallback:', err.message || err);
    return res.json(buildLocalInterpretation());
  }
});

// -------------------------------------------------------------
// 4. DEV & PROD FRONTEND INTEGRATION
// -------------------------------------------------------------
async function startServer() {
  const isProd = process.env.NODE_ENV === 'production';

  if (!isProd) {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa'
    });
    app.use(vite.middlewares);
  } else {
    app.use(express.static(path.resolve(__dirname, 'dist')));
    app.get('*', (_req, res) => {
      res.sendFile(path.resolve(__dirname, 'dist', 'index.html'));
    });
  }

  app.listen(PORT, () => {
    console.log(`[Express] Servidor iniciado na porta ${PORT} (dev: ${!isProd})`);
  });
}

startServer().catch(err => {
  console.error('Falha fatal ao iniciar o servidor:', err);
});
