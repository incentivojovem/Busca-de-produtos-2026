import express, { Request, Response } from 'express';
import cors from 'cors';
import path from 'path';
import fs from 'fs/promises';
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
// 3B. CONTROLE DE PEDIDOS (60 LINHAS + HISTÓRICO PÓS 00H)
// -------------------------------------------------------------
const FIREBASE_PROJECT_ID = 'productsearch231';
const FIREBASE_WEB_API_KEY =
  process.env.FIREBASE_WEB_API_KEY?.trim() || 'AIzaSyB5EVqvQUqHzOZAIGTaihQ8NW56i-Xr0bA';
const OWNER_ADMIN_EMAIL = 'juniorfran777@gmail.com';
const ORDER_CONTROL_DIR = path.resolve(__dirname, '.data');
const ORDER_CONTROL_FILE = path.join(ORDER_CONTROL_DIR, 'order-control.json');

interface ServerOrderRow {
  pedido: number;
  cliente: string;
  separador: string;
  obs: string;
  prioridade?: boolean;
  separado?: boolean;
  digitando?: boolean;
}

type ServerOrderSheetStatus = 'aberto' | 'concluido';

interface ServerOrderDay {
  dateKey: string;
  dateLabel: string;
  notaAnterior: string;
  rows: ServerOrderRow[];
  updatedAt: string;
  updatedBy?: string;
  status?: ServerOrderSheetStatus;
}

interface ServerOrderHistoryEntry extends ServerOrderDay {
  id: string;
  archivedAt: string;
  filledCount: number;
  status?: ServerOrderSheetStatus;
}

type ServerOrderRequestStatus = 'pendente' | 'aceito' | 'recusado' | 'cancelado';

interface ServerOrderSeparatorRequest {
  id: string;
  dateKey: string;
  historyId?: string;
  pedido: number;
  cliente: string;
  separador: string;
  status: ServerOrderRequestStatus;
  requestedAt: string;
  updatedAt: string;
  resolvedAt?: string;
  resolvedBy?: string;
}

const ORDER_SHORTAGE_NOTE_MAX_LENGTH = 200;

interface ServerOrderShortageNote {
  id: string;
  dateKey: string;
  historyId?: string;
  pedido: number;
  cliente: string;
  note: string;
  createdAt: string;
  updatedAt: string;
}

interface OrderControlStore {
  current: ServerOrderDay;
  history: ServerOrderHistoryEntry[];
  separators: string[];
  separatorEntries: Record<string, string>;
  separatorDepartures: Record<string, string>;
  blockedSeparators: string[];
  requests: ServerOrderSeparatorRequest[];
  shortageNotes: ServerOrderShortageNote[];
}

function getSaoPauloDateKey(date = new Date()): string {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone: 'America/Sao_Paulo',
    year: 'numeric',
    month: '2-digit',
    day: '2-digit'
  }).formatToParts(date);
  const y = parts.find(p => p.type === 'year')?.value || String(date.getFullYear());
  const m = parts.find(p => p.type === 'month')?.value || String(date.getMonth() + 1).padStart(2, '0');
  const d = parts.find(p => p.type === 'day')?.value || String(date.getDate()).padStart(2, '0');
  return `${y}-${m}-${d}`;
}

function formatPtBrDateFromKey(dateKey: string): string {
  const [y, m, d] = String(dateKey || '').split('-');
  if (!y || !m || !d) return dateKey;
  return `${d}/${m}/${y}`;
}

function createEmptyOrderRows(count = 60): ServerOrderRow[] {
  return Array.from({ length: count }, (_, idx) => ({
    pedido: idx + 1,
    cliente: '',
    separador: '',
    obs: '',
    prioridade: false,
    separado: false,
    digitando: false
  }));
}

function sanitizeOrderRows(rawRows: any): ServerOrderRow[] {
  const empty = createEmptyOrderRows(60);
  if (!Array.isArray(rawRows)) return empty;
  return empty.map((base, idx) => {
    const incoming = rawRows[idx] || {};
    return {
      pedido: idx + 1,
      cliente: String(incoming.cliente ?? '')
        .slice(0, 140)
        .toUpperCase()
        .trimStart(),
      separador: String(incoming.separador ?? '')
        .slice(0, 80)
        .toUpperCase()
        .trimStart(),
      obs: String(incoming.obs ?? '')
        .slice(0, 120)
        .toUpperCase()
        .trimStart(),
      prioridade: Boolean(incoming.prioridade),
      separado: Boolean(incoming.separado),
      digitando: Boolean(incoming.digitando)
    };
  });
}

function normalizeSeparatorName(raw: unknown): string {
  return String(raw ?? '')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, 80)
    .toUpperCase();
}

function parseSeparatorQueueOrder(raw: string): { orderNumber: number | null; displayName: string } {
  const clean = normalizeSeparatorName(raw);
  const match = clean.match(/^(\d+)\s*(?:[-–—.)]\s*|\s+)(.+)$/);
  if (match) {
    const num = Number.parseInt(match[1], 10);
    const namePart = match[2].trim();
    if (Number.isFinite(num) && num >= 0 && namePart) {
      return { orderNumber: num, displayName: namePart };
    }
  }
  return { orderNumber: null, displayName: clean };
}

function compareSeparatorsByQueueOrder(a: string, b: string): number {
  const pa = parseSeparatorQueueOrder(a);
  const pb = parseSeparatorQueueOrder(b);
  if (pa.orderNumber !== null && pb.orderNumber !== null) {
    if (pa.orderNumber !== pb.orderNumber) return pa.orderNumber - pb.orderNumber;
    return pa.displayName.localeCompare(pb.displayName, 'pt-BR', { numeric: true });
  }
  if (pa.orderNumber !== null) return -1;
  if (pb.orderNumber !== null) return 1;
  return a.localeCompare(b, 'pt-BR', { numeric: true });
}

function sanitizeSeparatorsList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    const clean = normalizeSeparatorName(item);
    if (!clean || seen.has(clean)) continue;
    seen.add(clean);
    result.push(clean);
    if (result.length >= 200) break;
  }
  return result.sort(compareSeparatorsByQueueOrder);
}

function sanitizeSeparatorDepartureTime(raw: unknown): string | null {
  const s = String(raw ?? '').trim();
  if (!s) return null;
  const m = s.match(/^(\d{1,2}):(\d{2})$/);
  if (!m) return null;
  const h = Number.parseInt(m[1], 10);
  const min = Number.parseInt(m[2], 10);
  if (!Number.isInteger(h) || !Number.isInteger(min) || h < 0 || h > 23 || min < 0 || min > 59) {
    return null;
  }
  return `${String(h).padStart(2, '0')}:${String(min).padStart(2, '0')}`;
}

function sanitizeSeparatorDepartures(raw: unknown): Record<string, string> {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) return {};
  const result: Record<string, string> = {};
  let count = 0;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    const parsedKey = parseSeparatorQueueOrder(k);
    const key = normalizeSeparatorName(parsedKey.displayName || k);
    const time = sanitizeSeparatorDepartureTime(v);
    if (!key || !time) continue;
    result[key] = time;
    count++;
    if (count >= 200) break;
  }
  return result;
}

function sanitizeBlockedSeparatorsList(raw: unknown): string[] {
  if (!Array.isArray(raw)) return [];
  const seen = new Set<string>();
  const result: string[] = [];
  for (const item of raw) {
    const parsedKey = parseSeparatorQueueOrder(item);
    const key = normalizeSeparatorName(parsedKey.displayName || item);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    result.push(key);
    if (result.length >= 200) break;
  }
  return result.sort((a, b) => a.localeCompare(b, 'pt-BR', { numeric: true }));
}

function makeOrderRequestId(dateKey: string, pedido: number): string {
  return `${dateKey}_${pedido}`;
}

function sanitizeSheetStatus(raw: unknown): ServerOrderSheetStatus | undefined {
  if (raw === 'aberto' || raw === 'concluido') return raw;
  return undefined;
}

function getSortedHistory(history: ServerOrderHistoryEntry[]): ServerOrderHistoryEntry[] {
  return [...history].sort((a, b) =>
    String(b.archivedAt || b.dateKey).localeCompare(String(a.archivedAt || a.dateKey))
  );
}

function getExposedHistoryMeta(store: OrderControlStore): {
  latestArchived: ServerOrderHistoryEntry | null;
  activeOpenHistory: ServerOrderHistoryEntry | null;
  exposedArchived: ServerOrderHistoryEntry | null;
} {
  const sorted = getSortedHistory(store.history || []);
  const latestArchived = sorted.length > 0 ? sorted[0] : null;
  const activeOpenHistory = sorted.find(h => h.status === 'aberto') || null;
  const exposedArchived = activeOpenHistory || latestArchived;
  return { latestArchived, activeOpenHistory, exposedArchived };
}

function getAllowedOrderDateKeys(store: OrderControlStore): Set<string> {
  const keys = new Set<string>([store.current.dateKey]);
  const { latestArchived, activeOpenHistory } = getExposedHistoryMeta(store);
  if (latestArchived?.dateKey) keys.add(latestArchived.dateKey);
  if (activeOpenHistory?.dateKey) keys.add(activeOpenHistory.dateKey);
  return keys;
}

function sanitizeOrderRequests(
  raw: unknown,
  allowedDateKeys: string | Set<string>,
  fallbackDateKey?: string
): ServerOrderSeparatorRequest[] {
  if (!Array.isArray(raw)) return [];
  const allowedSet = typeof allowedDateKeys === 'string' ? new Set([allowedDateKeys]) : allowedDateKeys;
  const defaultKey = fallbackDateKey || (typeof allowedDateKeys === 'string' ? allowedDateKeys : getSaoPauloDateKey());
  const byKey = new Map<string, ServerOrderSeparatorRequest>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<ServerOrderSeparatorRequest>;
    const pedido = Number(obj.pedido);
    if (!Number.isInteger(pedido) || pedido < 1 || pedido > 60) continue;
    const dateKey = typeof obj.dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.dateKey)
      ? obj.dateKey
      : defaultKey;
    if (!allowedSet.has(dateKey)) continue;
    const cliente = String(obj.cliente ?? '').slice(0, 140).toUpperCase().trim();
    const separador = normalizeSeparatorName(obj.separador);
    if (!cliente || !separador) continue;
    const statusRaw = String(obj.status ?? 'pendente');
    const status: ServerOrderRequestStatus =
      statusRaw === 'aceito' || statusRaw === 'recusado' || statusRaw === 'cancelado'
        ? statusRaw
        : 'pendente';
    const historyId = typeof obj.historyId === 'string' && obj.historyId.trim() ? obj.historyId.trim() : undefined;
    const id = makeOrderRequestId(dateKey, pedido);
    const dedupeKey = historyId ? `h:${historyId}:${pedido}` : id;
    const nowIso = new Date().toISOString();
    byKey.set(dedupeKey, {
      id,
      dateKey,
      ...(historyId ? { historyId } : {}),
      pedido,
      cliente,
      separador,
      status,
      requestedAt: String(obj.requestedAt || nowIso),
      updatedAt: String(obj.updatedAt || nowIso),
      ...(obj.resolvedAt ? { resolvedAt: String(obj.resolvedAt) } : {}),
      ...(obj.resolvedBy ? { resolvedBy: String(obj.resolvedBy).slice(0, 160) } : {})
    });
  }
  return Array.from(byKey.values()).sort((a, b) => a.pedido - b.pedido);
}

function removePendingRequestsForPedidos(
  store: OrderControlStore,
  pedidos: number[],
  dateKey?: string,
  historyId?: string
): void {
  if (!Array.isArray(store.requests) || pedidos.length === 0) return;
  const set = new Set(pedidos);
  store.requests = store.requests.filter(r => {
    if (r.status !== 'pendente' || !set.has(r.pedido)) return true;
    if (historyId) return r.historyId !== historyId;
    if (dateKey) return Boolean(r.historyId) || r.dateKey !== dateKey;
    return false;
  });
}

function sanitizeOrderShortageNotes(
  raw: unknown,
  allowedDateKeys: string | Set<string>,
  fallbackDateKey?: string
): ServerOrderShortageNote[] {
  if (!Array.isArray(raw)) return [];
  const allowedSet = typeof allowedDateKeys === 'string' ? new Set([allowedDateKeys]) : allowedDateKeys;
  const defaultKey = fallbackDateKey || (typeof allowedDateKeys === 'string' ? allowedDateKeys : getSaoPauloDateKey());
  const byKey = new Map<string, ServerOrderShortageNote>();
  for (const item of raw) {
    if (!item || typeof item !== 'object') continue;
    const obj = item as Partial<ServerOrderShortageNote>;
    const pedido = Number(obj.pedido);
    if (!Number.isInteger(pedido) || pedido < 1 || pedido > 60) continue;
    const dateKey = typeof obj.dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(obj.dateKey)
      ? obj.dateKey
      : defaultKey;
    if (!allowedSet.has(dateKey)) continue;
    const cliente = String(obj.cliente ?? '').slice(0, 140).toUpperCase().trim();
    const note = String(obj.note ?? '').trim().slice(0, ORDER_SHORTAGE_NOTE_MAX_LENGTH);
    if (!cliente || !note) continue;
    const historyId = typeof obj.historyId === 'string' && obj.historyId.trim() ? obj.historyId.trim() : undefined;
    const id = makeOrderRequestId(dateKey, pedido);
    const dedupeKey = historyId ? `h:${historyId}:${pedido}` : id;
    const nowIso = new Date().toISOString();
    byKey.set(dedupeKey, {
      id,
      dateKey,
      ...(historyId ? { historyId } : {}),
      pedido,
      cliente,
      note,
      createdAt: String(obj.createdAt || nowIso),
      updatedAt: String(obj.updatedAt || nowIso)
    });
  }
  return Array.from(byKey.values()).sort((a, b) => a.pedido - b.pedido);
}

function removeShortageNotesForPedidos(
  store: OrderControlStore,
  pedidos: number[],
  dateKey?: string,
  historyId?: string
): void {
  if (!Array.isArray(store.shortageNotes) || pedidos.length === 0) return;
  const set = new Set(pedidos);
  store.shortageNotes = store.shortageNotes.filter(n => {
    if (!set.has(n.pedido)) return true;
    if (historyId) return n.historyId !== historyId;
    if (dateKey) return Boolean(n.historyId) || n.dateKey !== dateKey;
    return false;
  });
}

function syncRowClienteInRelatedRecords(
  store: OrderControlStore,
  rows: ServerOrderRow[],
  dateKey?: string,
  historyId?: string
): void {
  if (!Array.isArray(rows) || rows.length === 0) return;
  const clienteByPedido = new Map<number, string>();
  for (const r of rows) {
    const clean = String(r.cliente ?? '').slice(0, 140).toUpperCase().trim();
    if (clean) clienteByPedido.set(r.pedido, clean);
  }
  const matchesTarget = (item: { dateKey: string; historyId?: string }) =>
    historyId
      ? item.historyId === historyId
      : Boolean(!item.historyId && (!dateKey || item.dateKey === dateKey));

  store.requests = store.requests.map(reqItem => {
    if (!matchesTarget(reqItem)) return reqItem;
    const updatedCliente = clienteByPedido.get(reqItem.pedido);
    if (!updatedCliente || reqItem.cliente === updatedCliente) return reqItem;
    return { ...reqItem, cliente: updatedCliente };
  });

  store.shortageNotes = store.shortageNotes.map(noteItem => {
    if (!matchesTarget(noteItem)) return noteItem;
    const updatedCliente = clienteByPedido.get(noteItem.pedido);
    if (!updatedCliente || noteItem.cliente === updatedCliente) return noteItem;
    return { ...noteItem, cliente: updatedCliente };
  });
}

function splitCurrentAndArchivedItems<T extends { dateKey: string; historyId?: string }>(
  items: T[],
  currentDateKey: string,
  exposedArchived: ServerOrderHistoryEntry | null
): { currentItems: T[]; archivedItems: T[] } {
  const currentItems = items.filter(item => !item.historyId && item.dateKey === currentDateKey);
  const archivedItems = exposedArchived
    ? items.filter(
        item =>
          (item.historyId && item.historyId === exposedArchived.id) ||
          (!item.historyId && item.dateKey === exposedArchived.dateKey && exposedArchived.dateKey !== currentDateKey)
      )
    : [];
  return { currentItems, archivedItems };
}

function buildOrderControlPayload(store: OrderControlStore, rolledOverFrom: string | null = null) {
  const { latestArchived, activeOpenHistory, exposedArchived } = getExposedHistoryMeta(store);
  const reqSplit = splitCurrentAndArchivedItems(store.requests, store.current.dateKey, exposedArchived);
  const noteSplit = splitCurrentAndArchivedItems(store.shortageNotes, store.current.dateKey, exposedArchived);
  return {
    data: store.current,
    separators: store.separators,
    separatorEntries: store.separatorEntries || {},
    separatorDepartures: store.separatorDepartures || {},
    blockedSeparators: sanitizeBlockedSeparatorsList(store.blockedSeparators),
    requests: reqSplit.currentItems,
    shortageNotes: noteSplit.currentItems,
    latestArchived,
    activeOpenHistory,
    archivedRequests: reqSplit.archivedItems,
    archivedShortageNotes: noteSplit.archivedItems,
    rolledOverFrom
  };
}

function hasOrderDayContent(day: ServerOrderDay): boolean {
  if (String(day.notaAnterior || '').trim() !== '') return true;
  return (
    Array.isArray(day.rows) &&
    day.rows.some(
      r =>
        r.cliente.trim() !== '' ||
        r.separador.trim() !== '' ||
        String(r.obs ?? '').trim() !== ''
    )
  );
}

function countFilledOrderRows(rows: ServerOrderRow[]): number {
  return rows.filter(
    r =>
      r.cliente.trim() !== '' ||
      r.separador.trim() !== '' ||
      String(r.obs ?? '').trim() !== ''
  ).length;
}

let orderControlMutex: Promise<any> = Promise.resolve();
function runWithOrderControlLock<T>(task: () => Promise<T>): Promise<T> {
  const next = orderControlMutex.then(task, task);
  orderControlMutex = next.catch(() => undefined);
  return next;
}

let orderStoreMemCache: { store: OrderControlStore; loadedAt: number } | null = null;
const ORDER_STORE_MEM_TTL_MS = 60_000;

async function readOrderStoreRaw(): Promise<OrderControlStore> {
  if (orderStoreMemCache && Date.now() - orderStoreMemCache.loadedAt < ORDER_STORE_MEM_TTL_MS) {
    return orderStoreMemCache.store;
  }

  const todayKey = getSaoPauloDateKey();
  try {
    const raw = await fs.readFile(ORDER_CONTROL_FILE, 'utf-8');
    const parsed = JSON.parse(raw) as Partial<OrderControlStore>;
    const currentDateKey = typeof parsed?.current?.dateKey === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(parsed.current.dateKey)
      ? parsed.current.dateKey
      : todayKey;
    const currentStatus = sanitizeSheetStatus(parsed?.current?.status);
    const current: ServerOrderDay = {
      dateKey: currentDateKey,
      dateLabel: formatPtBrDateFromKey(currentDateKey),
      notaAnterior: String(parsed?.current?.notaAnterior ?? '').slice(0, 120),
      rows: sanitizeOrderRows(parsed?.current?.rows),
      updatedAt: String(parsed?.current?.updatedAt || new Date().toISOString()),
      updatedBy: parsed?.current?.updatedBy ? String(parsed.current.updatedBy) : undefined,
      ...(currentStatus ? { status: currentStatus } : {})
    };
    const history: ServerOrderHistoryEntry[] = Array.isArray(parsed?.history)
      ? parsed.history.map((h: any) => {
          const dk = typeof h?.dateKey === 'string' ? h.dateKey : todayKey;
          const rows = sanitizeOrderRows(h?.rows);
          const status: ServerOrderSheetStatus = h?.status === 'aberto' ? 'aberto' : 'concluido';
          return {
            id: String(h?.id || dk),
            dateKey: dk,
            dateLabel: String(h?.dateLabel || formatPtBrDateFromKey(dk)),
            notaAnterior: String(h?.notaAnterior ?? '').slice(0, 120),
            rows,
            updatedAt: String(h?.updatedAt || h?.archivedAt || new Date().toISOString()),
            updatedBy: h?.updatedBy ? String(h.updatedBy) : undefined,
            archivedAt: String(h?.archivedAt || new Date().toISOString()),
            filledCount: typeof h?.filledCount === 'number' ? h.filledCount : countFilledOrderRows(rows),
            status
          };
        })
      : [];
    const separators = sanitizeSeparatorsList(parsed?.separators);
    const separatorEntries = sanitizeSeparatorDepartures(parsed?.separatorEntries);
    const separatorDepartures = sanitizeSeparatorDepartures(parsed?.separatorDepartures);
    const blockedSeparators = sanitizeBlockedSeparatorsList(parsed?.blockedSeparators);
    const tempStore: OrderControlStore = {
      current,
      history,
      separators,
      separatorEntries,
      separatorDepartures,
      blockedSeparators,
      requests: [],
      shortageNotes: []
    };
    const allowedKeys = getAllowedOrderDateKeys(tempStore);
    const requests = sanitizeOrderRequests(parsed?.requests, allowedKeys, currentDateKey);
    const shortageNotes = sanitizeOrderShortageNotes(parsed?.shortageNotes, allowedKeys, currentDateKey);
    const store: OrderControlStore = {
      current,
      history,
      separators,
      separatorEntries,
      separatorDepartures,
      blockedSeparators,
      requests,
      shortageNotes
    };
    orderStoreMemCache = { store, loadedAt: Date.now() };
    return store;
  } catch {
    const emptyStore: OrderControlStore = {
      current: {
        dateKey: todayKey,
        dateLabel: formatPtBrDateFromKey(todayKey),
        notaAnterior: '',
        rows: createEmptyOrderRows(60),
        updatedAt: new Date().toISOString()
      },
      history: [],
      separators: [],
      separatorEntries: {},
      separatorDepartures: {},
      blockedSeparators: [],
      requests: [],
      shortageNotes: []
    };
    orderStoreMemCache = { store: emptyStore, loadedAt: Date.now() };
    return emptyStore;
  }
}

type OrderControlSseClient = { id: number; res: Response };
let orderControlSseNextId = 1;
const orderControlSseClients = new Set<OrderControlSseClient>();

type OrderBroadcastOptions = {
  omitEmptySeparators?: boolean;
  omitEmptyEntries?: boolean;
  omitEmptyDepartures?: boolean;
  omitEmptyBlocked?: boolean;
};

function broadcastOrderControlUpdate(
  store: OrderControlStore,
  rolledOverFrom: string | null = null,
  options?: OrderBroadcastOptions
): void {
  if (orderControlSseClients.size === 0) return;
  const fullPayload = buildOrderControlPayload(store, rolledOverFrom);
  const payloadObj: Record<string, unknown> = { ...fullPayload };
  if (options?.omitEmptySeparators && store.separators.length === 0) {
    delete payloadObj.separators;
  }
  if (options?.omitEmptyEntries && Object.keys(store.separatorEntries || {}).length === 0) {
    delete payloadObj.separatorEntries;
  }
  if (options?.omitEmptyDepartures && Object.keys(store.separatorDepartures || {}).length === 0) {
    delete payloadObj.separatorDepartures;
  }
  if (options?.omitEmptyBlocked && sanitizeBlockedSeparatorsList(store.blockedSeparators).length === 0) {
    delete payloadObj.blockedSeparators;
  }
  const chunk = `event: update\ndata: ${JSON.stringify(payloadObj)}\n\n`;
  for (const client of orderControlSseClients) {
    try {
      client.res.write(chunk);
    } catch {
      orderControlSseClients.delete(client);
    }
  }
}

async function writeOrderStore(
  store: OrderControlStore,
  rolledOverFrom: string | null = null,
  broadcastOptions?: OrderBroadcastOptions
): Promise<void> {
  await fs.mkdir(ORDER_CONTROL_DIR, { recursive: true });
  const tmpFile = `${ORDER_CONTROL_FILE}.tmp-${Date.now()}`;
  await fs.writeFile(tmpFile, JSON.stringify(store, null, 2), 'utf-8');
  await fs.rename(tmpFile, ORDER_CONTROL_FILE);
  orderStoreMemCache = { store, loadedAt: Date.now() };
  broadcastOrderControlUpdate(store, rolledOverFrom, broadcastOptions);
}

async function ensureOrderRollover(): Promise<{ store: OrderControlStore; rolledOverFrom: string | null }> {
  const store = await readOrderStoreRaw();
  const todayKey = getSaoPauloDateKey();
  let rolledOverFrom: string | null = null;

  if (store.current.dateKey !== todayKey) {
    rolledOverFrom = store.current.dateKey;
    const oldDateKey = store.current.dateKey;
    let archivedEntryId: string | null = null;
    if (hasOrderDayContent(store.current)) {
      const filledCount = countFilledOrderRows(store.current.rows);
      const keepOpen = store.current.status === 'aberto';
      if (keepOpen) {
        store.history = store.history.map(h =>
          h.status === 'aberto' ? { ...h, status: 'concluido' as const } : h
        );
      }
      const archiveEntry: ServerOrderHistoryEntry = {
        id: oldDateKey,
        dateKey: oldDateKey,
        dateLabel: store.current.dateLabel || formatPtBrDateFromKey(oldDateKey),
        notaAnterior: store.current.notaAnterior,
        rows: store.current.rows,
        updatedAt: store.current.updatedAt,
        updatedBy: store.current.updatedBy,
        archivedAt: new Date().toISOString(),
        filledCount,
        status: keepOpen ? 'aberto' : 'concluido'
      };
      archivedEntryId = archiveEntry.id;
      const existingIdx = store.history.findIndex(h => h.id === archiveEntry.id);
      if (existingIdx >= 0) {
        store.history[existingIdx] = archiveEntry;
      } else {
        store.history.unshift(archiveEntry);
      }
      store.history.sort((a, b) => b.archivedAt.localeCompare(a.archivedAt));
      store.history = store.history.slice(0, 400);
    }

    // Tag requests and shortage notes from the rolled-over day with its historyId so separators can continue seamlessly
    if (archivedEntryId) {
      store.requests = store.requests.map(r =>
        !r.historyId && r.dateKey === oldDateKey ? { ...r, historyId: archivedEntryId! } : r
      );
      store.shortageNotes = store.shortageNotes.map(n =>
        !n.historyId && n.dateKey === oldDateKey ? { ...n, historyId: archivedEntryId! } : n
      );
    }

    store.current = {
      dateKey: todayKey,
      dateLabel: formatPtBrDateFromKey(todayKey),
      notaAnterior: '',
      rows: createEmptyOrderRows(60),
      updatedAt: new Date().toISOString(),
      updatedBy: 'auto-rollover-00h'
    };
    const allowedKeys = getAllowedOrderDateKeys(store);
    store.requests = store.requests.filter(r => allowedKeys.has(r.dateKey));
    store.shortageNotes = store.shortageNotes.filter(n => allowedKeys.has(n.dateKey));
    await writeOrderStore(store, rolledOverFrom);
  }

  return { store, rolledOverFrom };
}

const ADMIN_CACHE_TTL_MS = 5 * 60 * 1000;
const adminAuthCache = new Map<string, { uid: string; email: string; isAdmin: boolean; expiresAt: number }>();
const adminRoleByUidCache = new Map<string, { isAdmin: boolean; expiresAt: number }>();

function pruneAuthCaches(): void {
  const now = Date.now();
  if (adminAuthCache.size > 200) {
    for (const [k, v] of adminAuthCache.entries()) {
      if (v.expiresAt <= now) adminAuthCache.delete(k);
    }
  }
  if (adminRoleByUidCache.size > 200) {
    for (const [k, v] of adminRoleByUidCache.entries()) {
      if (v.expiresAt <= now) adminRoleByUidCache.delete(k);
    }
  }
}

function extractFirestoreStringField(fields: Record<string, any> | undefined, keys: string[]): string {
  if (!fields || typeof fields !== 'object') return '';
  for (const k of keys) {
    const val = fields[k]?.stringValue;
    if (typeof val === 'string' && val.trim()) return val.trim();
  }
  return '';
}

function isAdminRoleString(s: string): boolean {
  const cleaned = s.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]/g, '');
  return ['adm', 'admin', 'administrador', 'adm02', 'adm2'].includes(cleaned);
}

async function verifyAdminRequest(req: Request): Promise<{ ok: true; uid: string; email: string } | { ok: false; status: number; error: string }> {
  const authHeader = String(req.headers.authorization || '');
  const match = authHeader.match(/^Bearer\s+(.+)$/i);
  const idToken = match?.[1]?.trim();
  if (!idToken) {
    return { ok: false, status: 401, error: 'Autenticação administrativa necessária.' };
  }

  const tokenHash = crypto.createHash('sha256').update(idToken).digest('hex');
  const cached = adminAuthCache.get(tokenHash);
  if (cached && cached.expiresAt > Date.now()) {
    if (!cached.isAdmin) {
      return { ok: false, status: 403, error: 'Apenas administradores podem preencher ou editar esta lista.' };
    }
    return { ok: true, uid: cached.uid, email: cached.email };
  }

  try {
    const lookupRes = await fetch(
      `https://identitytoolkit.googleapis.com/v1/accounts:lookup?key=${encodeURIComponent(FIREBASE_WEB_API_KEY)}`,
      {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ idToken }),
        signal: AbortSignal.timeout(7000)
      }
    );

    if (!lookupRes.ok) {
      return { ok: false, status: 401, error: 'Sessão inválida ou expirada. Faça login novamente.' };
    }

    const lookupData = (await lookupRes.json()) as any;
    const userObj = Array.isArray(lookupData?.users) ? lookupData.users[0] : null;
    const uid = String(userObj?.localId || '').trim();
    const email = String(userObj?.email || '').trim();
    const displayName = String(userObj?.displayName || '').trim();

    if (!uid || !email) {
      return { ok: false, status: 401, error: 'Usuário não identificado.' };
    }

    let isAdmin = email.toLowerCase() === OWNER_ADMIN_EMAIL;
    const cachedRoleByUid = !isAdmin ? adminRoleByUidCache.get(uid) : undefined;
    const hasFreshRoleCache = Boolean(cachedRoleByUid && cachedRoleByUid.expiresAt > Date.now());
    if (hasFreshRoleCache && cachedRoleByUid) {
      isAdmin = cachedRoleByUid.isAdmin;
    }

    if (!isAdmin && !hasFreshRoleCache) {
      const candidateDocIds = Array.from(
        new Set(
          [
            uid,
            email.toLowerCase(),
            email,
            displayName ? `${displayName} - ${email.toLowerCase()}` : ''
          ].filter(Boolean)
        )
      );

      for (const docId of candidateDocIds) {
        try {
          const fsRes = await fetch(
            `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents/users/${encodeURIComponent(docId)}`,
            {
              headers: { Authorization: `Bearer ${idToken}` },
              signal: AbortSignal.timeout(5000)
            }
          );
          if (fsRes.ok) {
            const fsDoc = (await fsRes.json()) as any;
            const statusVal = extractFirestoreStringField(fsDoc?.fields, ['status', 'Status', 'role', 'tipoConta']);
            if (isAdminRoleString(statusVal)) {
              isAdmin = true;
              break;
            }
          }
        } catch {
          // continue checking candidate IDs
        }
      }

      if (!isAdmin) {
        try {
          const queryRes = await fetch(
            `https://firestore.googleapis.com/v1/projects/${FIREBASE_PROJECT_ID}/databases/(default)/documents:runQuery`,
            {
              method: 'POST',
              headers: {
                Authorization: `Bearer ${idToken}`,
                'Content-Type': 'application/json'
              },
              body: JSON.stringify({
                structuredQuery: {
                  from: [{ collectionId: 'users' }],
                  where: {
                    fieldFilter: {
                      field: { fieldPath: 'uid' },
                      op: 'EQUAL',
                      value: { stringValue: uid }
                    }
                  },
                  limit: 5
                }
              }),
              signal: AbortSignal.timeout(5000)
            }
          );
          if (queryRes.ok) {
            const rows = (await queryRes.json()) as any[];
            for (const row of Array.isArray(rows) ? rows : []) {
              const statusVal = extractFirestoreStringField(row?.document?.fields, ['status', 'Status', 'role', 'tipoConta']);
              if (isAdminRoleString(statusVal)) {
                isAdmin = true;
                break;
              }
            }
          }
        } catch {
          // ignore query fallback error
        }
      }
    }

    pruneAuthCaches();
    adminRoleByUidCache.set(uid, {
      isAdmin,
      expiresAt: Date.now() + ADMIN_CACHE_TTL_MS
    });
    adminAuthCache.set(tokenHash, {
      uid,
      email,
      isAdmin,
      expiresAt: Date.now() + ADMIN_CACHE_TTL_MS
    });

    if (!isAdmin) {
      return { ok: false, status: 403, error: 'Apenas administradores podem preencher ou editar esta lista.' };
    }

    return { ok: true, uid, email };
  } catch (err: any) {
    return { ok: false, status: 500, error: 'Erro ao validar permissões de administrador.' };
  }
}

// Public read-only endpoint for QR Code and initial check (auto-rolls over after 00h)
app.get('/api/order-control', async (_req: Request, res: Response) => {
  try {
    const result = await runWithOrderControlLock(() => ensureOrderRollover());
    return res.json({
      success: true,
      ...buildOrderControlPayload(result.store, result.rolledOverFrom)
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'Falha ao carregar Controle de Pedidos.' });
  }
});

// Real-time Server-Sent Events stream for instant cross-device/tab updates
app.get('/api/order-control/stream', async (req: Request, res: Response) => {
  res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
  res.setHeader('Cache-Control', 'no-cache, no-transform');
  res.setHeader('Connection', 'keep-alive');
  res.setHeader('X-Accel-Buffering', 'no');
  res.flushHeaders?.();

  const client: OrderControlSseClient = { id: orderControlSseNextId++, res };
  orderControlSseClients.add(client);

  try {
    const result = await runWithOrderControlLock(() => ensureOrderRollover());
    const payload = JSON.stringify(buildOrderControlPayload(result.store, result.rolledOverFrom));
    res.write(`event: update\ndata: ${payload}\n\n`);
  } catch {
    // Keep stream open if snapshot read transiently fails
  }

  const keepAlive = setInterval(() => {
    try {
      res.write(': keep-alive\n\n');
    } catch {
      clearInterval(keepAlive);
      orderControlSseClients.delete(client);
    }
  }, 25_000);

  req.on('close', () => {
    clearInterval(keepAlive);
    orderControlSseClients.delete(client);
  });
});

// Read saved separator names, fixed entry times & fixed departure times
app.get('/api/order-control/separators', async (_req: Request, res: Response) => {
  try {
    const result = await runWithOrderControlLock(() => ensureOrderRollover());
    return res.json({
      success: true,
      separators: result.store.separators,
      separatorEntries: result.store.separatorEntries || {},
      separatorDepartures: result.store.separatorDepartures || {},
      blockedSeparators: sanitizeBlockedSeparatorsList(result.store.blockedSeparators)
    });
  } catch {
    return res.status(500).json({ error: 'Falha ao carregar separadores.' });
  }
});

// ADM-only add a saved separator name
app.post('/api/order-control/separators', async (req: Request, res: Response) => {
  const authCheck = await verifyAdminRequest(req);
  if (!authCheck.ok) {
    return res.status(authCheck.status).json({ error: authCheck.error });
  }

  const cleanName = normalizeSeparatorName(req.body?.name);
  if (!cleanName) {
    return res.status(400).json({ error: 'Informe o nome do separador.' });
  }
  const entryTime = sanitizeSeparatorDepartureTime(req.body?.entryTime);
  const departureTime = sanitizeSeparatorDepartureTime(req.body?.departureTime);

  try {
    const result = await runWithOrderControlLock(async () => {
      const { store } = await ensureOrderRollover();
      store.separators = sanitizeSeparatorsList([...store.separators, cleanName]);
      const key = parseSeparatorQueueOrder(cleanName).displayName || cleanName;
      const nextEntries = sanitizeSeparatorDepartures(store.separatorEntries);
      if (entryTime) {
        nextEntries[key] = entryTime;
      }
      store.separatorEntries = nextEntries;
      const nextDeps = sanitizeSeparatorDepartures(store.separatorDepartures);
      if (departureTime) {
        nextDeps[key] = departureTime;
      }
      store.separatorDepartures = nextDeps;
      store.blockedSeparators = sanitizeBlockedSeparatorsList(store.blockedSeparators);
      await writeOrderStore(store);
      return {
        separators: store.separators,
        separatorEntries: store.separatorEntries,
        separatorDepartures: store.separatorDepartures,
        blockedSeparators: store.blockedSeparators
      };
    });
    return res.json({
      success: true,
      separators: result.separators,
      separatorEntries: result.separatorEntries,
      separatorDepartures: result.separatorDepartures,
      blockedSeparators: result.blockedSeparators,
      added: cleanName
    });
  } catch {
    return res.status(500).json({ error: 'Falha ao salvar separador.' });
  }
});

// ADM-only replace saved separators list and/or fixed entry/departure times
app.put('/api/order-control/separators', async (req: Request, res: Response) => {
  const authCheck = await verifyAdminRequest(req);
  if (!authCheck.ok) {
    return res.status(authCheck.status).json({ error: authCheck.error });
  }

  const hasSeparators = Array.isArray(req.body?.separators);
  const hasEntries = Boolean(req.body?.separatorEntries && typeof req.body.separatorEntries === 'object');
  const hasDepartures = Boolean(
    req.body?.separatorDepartures && typeof req.body.separatorDepartures === 'object'
  );
  const hasBlocked = Array.isArray(req.body?.blockedSeparators);

  try {
    const result = await runWithOrderControlLock(async () => {
      const { store } = await ensureOrderRollover();
      if (hasSeparators) {
        store.separators = sanitizeSeparatorsList(req.body.separators);
      }
      if (hasEntries) {
        store.separatorEntries = sanitizeSeparatorDepartures(req.body.separatorEntries);
      } else {
        store.separatorEntries = sanitizeSeparatorDepartures(store.separatorEntries);
      }
      if (hasDepartures) {
        store.separatorDepartures = sanitizeSeparatorDepartures(req.body.separatorDepartures);
      } else {
        store.separatorDepartures = sanitizeSeparatorDepartures(store.separatorDepartures);
      }
      if (hasBlocked) {
        store.blockedSeparators = sanitizeBlockedSeparatorsList(req.body.blockedSeparators);
      } else {
        store.blockedSeparators = sanitizeBlockedSeparatorsList(store.blockedSeparators);
      }
      await writeOrderStore(store, null, {
        omitEmptySeparators: !hasSeparators,
        omitEmptyEntries: !hasEntries,
        omitEmptyDepartures: !hasDepartures,
        omitEmptyBlocked: !hasBlocked
      });
      return {
        separators: store.separators,
        separatorEntries: store.separatorEntries,
        separatorDepartures: store.separatorDepartures,
        blockedSeparators: store.blockedSeparators
      };
    });
    return res.json({
      success: true,
      ...(hasSeparators || result.separators.length > 0 ? { separators: result.separators } : {}),
      ...(hasEntries || Object.keys(result.separatorEntries).length > 0
        ? { separatorEntries: result.separatorEntries }
        : {}),
      ...(hasDepartures || Object.keys(result.separatorDepartures).length > 0
        ? { separatorDepartures: result.separatorDepartures }
        : {}),
      ...(hasBlocked || result.blockedSeparators.length > 0
        ? { blockedSeparators: result.blockedSeparators }
        : {})
    });
  } catch {
    return res.status(500).json({ error: 'Falha ao atualizar lista de separadores.' });
  }
});

// ADM-only remove a saved separator name
app.delete('/api/order-control/separators', async (req: Request, res: Response) => {
  const authCheck = await verifyAdminRequest(req);
  if (!authCheck.ok) {
    return res.status(authCheck.status).json({ error: authCheck.error });
  }

  const rawName = req.query?.name ?? req.body?.name;
  const cleanName = normalizeSeparatorName(rawName);
  if (!cleanName) {
    return res.status(400).json({ error: 'Nome do separador é obrigatório.' });
  }

  try {
    const result = await runWithOrderControlLock(async () => {
      const { store } = await ensureOrderRollover();
      store.separators = store.separators.filter(s => normalizeSeparatorName(s) !== cleanName);
      const removedKey = parseSeparatorQueueOrder(cleanName).displayName || cleanName;
      const stillExists = store.separators.some(
        s => (parseSeparatorQueueOrder(s).displayName || s) === removedKey
      );
      const nextEntries = sanitizeSeparatorDepartures(store.separatorEntries);
      if (!stillExists && removedKey in nextEntries) {
        delete nextEntries[removedKey];
      }
      store.separatorEntries = nextEntries;
      const nextDeps = sanitizeSeparatorDepartures(store.separatorDepartures);
      if (!stillExists && removedKey in nextDeps) {
        delete nextDeps[removedKey];
      }
      store.separatorDepartures = nextDeps;
      const nextBlocked = sanitizeBlockedSeparatorsList(store.blockedSeparators).filter(
        k => stillExists || k !== removedKey
      );
      store.blockedSeparators = nextBlocked;
      await writeOrderStore(store);
      return {
        separators: store.separators,
        separatorEntries: store.separatorEntries,
        separatorDepartures: store.separatorDepartures,
        blockedSeparators: store.blockedSeparators
      };
    });
    return res.json({
      success: true,
      separators: result.separators,
      separatorEntries: result.separatorEntries,
      separatorDepartures: result.separatorDepartures,
      blockedSeparators: result.blockedSeparators
    });
  } catch {
    return res.status(500).json({ error: 'Falha ao remover separador.' });
  }
});

// Public read endpoint for pending separation requests of today
app.get('/api/order-control/separator-requests', async (_req: Request, res: Response) => {
  try {
    const result = await runWithOrderControlLock(() => ensureOrderRollover());
    return res.json({
      success: true,
      requests: result.store.requests
    });
  } catch {
    return res.status(500).json({ error: 'Falha ao carregar solicitações de separação.' });
  }
});

// Public endpoint: non-admin separator requests to mark an order (today or exposed archived sheet)
app.post('/api/order-control/separator-request', async (req: Request, res: Response) => {
  const pedido = Number(req.body?.pedido);
  const rawSep = normalizeSeparatorName(req.body?.separador);
  const clientDateKey = typeof req.body?.dateKey === 'string' ? req.body.dateKey.trim() : '';
  const targetHistoryId = typeof req.body?.historyId === 'string' ? req.body.historyId.trim() : '';

  if (!Number.isInteger(pedido) || pedido < 1 || pedido > 60) {
    return res.status(400).json({ error: 'Número do pedido inválido (deve ser entre 1 e 60).' });
  }
  if (!rawSep) {
    return res.status(400).json({ error: 'Selecione um nome de separador válido.' });
  }

  try {
    const outcome = await runWithOrderControlLock(async () => {
      const { store } = await ensureOrderRollover();

      if (!store.separators.includes(rawSep)) {
        return {
          errorStatus: 400 as const,
          error: 'Escolha apenas um nome de separador cadastrado pelo administrador.'
        };
      }
      const sepKey = parseSeparatorQueueOrder(rawSep).displayName || rawSep;
      if (sanitizeBlockedSeparatorsList(store.blockedSeparators).includes(sepKey)) {
        return {
          errorStatus: 403 as const,
          error: 'Este separador está bloqueado pelo administrador no momento.'
        };
      }

      let targetRows = store.current.rows;
      let targetDateKey = store.current.dateKey;
      let resolvedHistoryId: string | undefined;

      if (targetHistoryId) {
        const { latestArchived, activeOpenHistory } = getExposedHistoryMeta(store);
        const targetHist = store.history.find(
          h =>
            h.id === targetHistoryId &&
            (h.id === activeOpenHistory?.id || h.id === latestArchived?.id)
        );
        if (!targetHist) {
          return { errorStatus: 404 as const, error: 'Planilha arquivada não disponível para marcação.' };
        }
        targetRows = targetHist.rows;
        targetDateKey = targetHist.dateKey;
        resolvedHistoryId = targetHist.id;
      } else if (clientDateKey && clientDateKey !== store.current.dateKey) {
        return { errorStatus: 409 as const, error: 'O dia virou após 00h. Atualize a página antes de solicitar.' };
      }

      const row = targetRows[pedido - 1];
      if (!row || !row.cliente.trim()) {
        return { errorStatus: 400 as const, error: 'Este pedido não possui cliente preenchido.' };
      }
      if (row.separador.trim()) {
        return { errorStatus: 409 as const, error: `Este pedido já foi separado por ${row.separador}.` };
      }
      if (row.digitando && !row.separado) {
        return {
          errorStatus: 409 as const,
          error: 'Este pedido está em digitação e ainda não foi liberado para separação.'
        };
      }

      const id = makeOrderRequestId(targetDateKey, pedido);
      const nowIso = new Date().toISOString();
      const matchesExisting = (r: ServerOrderSeparatorRequest) =>
        resolvedHistoryId
          ? r.historyId === resolvedHistoryId && r.pedido === pedido
          : !r.historyId && r.id === id;

      const existing = store.requests.find(matchesExisting);
      const nextReq: ServerOrderSeparatorRequest = {
        id,
        dateKey: targetDateKey,
        ...(resolvedHistoryId ? { historyId: resolvedHistoryId } : {}),
        pedido,
        cliente: row.cliente.trim().slice(0, 140).toUpperCase(),
        separador: rawSep,
        status: 'pendente',
        requestedAt: existing && existing.status === 'pendente' ? existing.requestedAt : nowIso,
        updatedAt: nowIso
      };

      store.requests = [
        ...store.requests.filter(r => !matchesExisting(r)),
        nextReq
      ].sort((a, b) => a.pedido - b.pedido);

      await writeOrderStore(store);
      const payload = buildOrderControlPayload(store);
      return {
        ok: true as const,
        request: nextReq,
        requests: resolvedHistoryId ? payload.archivedRequests : payload.requests
      };
    });

    if ('errorStatus' in outcome && typeof outcome.errorStatus === 'number') {
      return res.status(outcome.errorStatus).json({ error: outcome.error });
    }

    return res.json({
      success: true,
      request: outcome.request,
      requests: outcome.requests
    });
  } catch {
    return res.status(500).json({ error: 'Falha ao enviar solicitação de separação.' });
  }
});

// Public endpoint: cancel a pending separation request for a row (today or archived sheet)
app.post('/api/order-control/separator-request/cancel', async (req: Request, res: Response) => {
  const pedido = Number(req.body?.pedido);
  const targetHistoryId = typeof req.body?.historyId === 'string' ? req.body.historyId.trim() : '';
  if (!Number.isInteger(pedido) || pedido < 1 || pedido > 60) {
    return res.status(400).json({ error: 'Número do pedido inválido.' });
  }

  try {
    const outcome = await runWithOrderControlLock(async () => {
      const { store } = await ensureOrderRollover();
      const id = makeOrderRequestId(store.current.dateKey, pedido);
      const matchesTarget = (r: ServerOrderSeparatorRequest) =>
        targetHistoryId
          ? r.historyId === targetHistoryId && r.pedido === pedido
          : !r.historyId && r.id === id;

      const existing = store.requests.find(matchesTarget);
      if (!existing || existing.status !== 'pendente') {
        const payload = buildOrderControlPayload(store);
        return { requests: targetHistoryId ? payload.archivedRequests : payload.requests };
      }
      const nowIso = new Date().toISOString();
      const updated: ServerOrderSeparatorRequest = {
        ...existing,
        status: 'cancelado',
        updatedAt: nowIso
      };
      store.requests = [
        ...store.requests.filter(r => !matchesTarget(r)),
        updated
      ].sort((a, b) => a.pedido - b.pedido);
      await writeOrderStore(store);
      const payload = buildOrderControlPayload(store);
      return {
        request: updated,
        requests: targetHistoryId ? payload.archivedRequests : payload.requests
      };
    });

    return res.json({
      success: true,
      request: outcome.request ?? null,
      requests: outcome.requests
    });
  } catch {
    return res.status(500).json({ error: 'Falha ao cancelar solicitação.' });
  }
});

// ADM-only endpoint: accept or reject a pending separation request (today or archived sheet)
app.post('/api/order-control/separator-request/resolve', async (req: Request, res: Response) => {
  const authCheck = await verifyAdminRequest(req);
  if (!authCheck.ok) {
    return res.status(authCheck.status).json({ error: authCheck.error });
  }

  const action = String(req.body?.action ?? '').trim().toLowerCase();
  const acceptAll = Boolean(req.body?.acceptAll);
  const pedido = Number(req.body?.pedido);
  const targetHistoryId = typeof req.body?.historyId === 'string' ? req.body.historyId.trim() : '';

  if (action !== 'accept' && action !== 'reject') {
    return res.status(400).json({ error: 'Ação inválida. Use "accept" ou "reject".' });
  }
  if (!acceptAll && (!Number.isInteger(pedido) || pedido < 1 || pedido > 60)) {
    return res.status(400).json({ error: 'Número do pedido inválido.' });
  }

  try {
    const outcome = await runWithOrderControlLock(async () => {
      const { store } = await ensureOrderRollover();
      const nowIso = new Date().toISOString();

      if (targetHistoryId) {
        const histIdx = store.history.findIndex(h => h.id === targetHistoryId);
        if (histIdx === -1) {
          return {
            errorStatus: 404 as const,
            error: 'Planilha arquivada não encontrada.'
          };
        }
        const histEntry = store.history[histIdx];
        const nextRows = histEntry.rows.map(r => ({ ...r }));
        const targets = acceptAll
          ? store.requests.filter(r => r.status === 'pendente' && r.historyId === targetHistoryId)
          : store.requests.filter(
              r => r.status === 'pendente' && r.historyId === targetHistoryId && r.pedido === pedido
            );

        if (targets.length === 0) {
          return {
            errorStatus: 404 as const,
            error: 'Nenhuma solicitação pendente encontrada para esta planilha.'
          };
        }

        let changedData = false;
        let resolvedCount = 0;
        const targetKeySet = new Set(targets.map(t => `${t.historyId || ''}:${t.pedido}`));
        const updatedMap = new Map<string, ServerOrderSeparatorRequest>();

        for (const reqItem of targets) {
          const rowIdx = reqItem.pedido - 1;
          const row = nextRows[rowIdx];
          const k = `${reqItem.historyId || ''}:${reqItem.pedido}`;
          if (action === 'accept' && row && row.cliente.trim()) {
            nextRows[rowIdx] = {
              ...row,
              separador: normalizeSeparatorName(reqItem.separador),
              separado: false
            };
            changedData = true;
            updatedMap.set(k, {
              ...reqItem,
              status: 'aceito',
              updatedAt: nowIso,
              resolvedAt: nowIso,
              resolvedBy: authCheck.email
            });
          } else {
            updatedMap.set(k, {
              ...reqItem,
              status: 'recusado',
              updatedAt: nowIso,
              resolvedAt: nowIso,
              resolvedBy: authCheck.email
            });
          }
          resolvedCount += 1;
        }

        store.requests = store.requests.map(r => {
          const k = `${r.historyId || ''}:${r.pedido}`;
          return targetKeySet.has(k) ? updatedMap.get(k)! : r;
        });

        if (changedData) {
          store.history[histIdx] = {
            ...histEntry,
            rows: nextRows,
            filledCount: countFilledOrderRows(nextRows),
            updatedAt: nowIso,
            updatedBy: authCheck.email
          };
        }

        await writeOrderStore(store);
        const payload = buildOrderControlPayload(store);
        return {
          ok: true as const,
          resolvedCount,
          data: store.current,
          historyItem: store.history[histIdx],
          requests: payload.archivedRequests
        };
      }

      const nextRows = store.current.rows.map(r => ({ ...r }));
      let changedData = false;
      let resolvedCount = 0;

      const targets = acceptAll
        ? store.requests.filter(r => r.status === 'pendente' && !r.historyId && r.dateKey === store.current.dateKey)
        : store.requests.filter(
            r => r.status === 'pendente' && !r.historyId && r.dateKey === store.current.dateKey && r.pedido === pedido
          );

      if (targets.length === 0) {
        return {
          errorStatus: 404 as const,
          error: 'Nenhuma solicitação pendente encontrada para este pedido.'
        };
      }

      const targetIds = new Set(targets.map(t => t.id));
      const updatedMap = new Map<string, ServerOrderSeparatorRequest>();

      for (const reqItem of targets) {
        const rowIdx = reqItem.pedido - 1;
        const row = nextRows[rowIdx];
        if (action === 'accept' && row && row.cliente.trim()) {
          nextRows[rowIdx] = {
            ...row,
            separador: normalizeSeparatorName(reqItem.separador),
            separado: false
          };
          changedData = true;
          updatedMap.set(reqItem.id, {
            ...reqItem,
            status: 'aceito',
            updatedAt: nowIso,
            resolvedAt: nowIso,
            resolvedBy: authCheck.email
          });
          resolvedCount += 1;
        } else {
          updatedMap.set(reqItem.id, {
            ...reqItem,
            status: 'recusado',
            updatedAt: nowIso,
            resolvedAt: nowIso,
            resolvedBy: authCheck.email
          });
          resolvedCount += 1;
        }
      }

      store.requests = store.requests.map(r =>
        !r.historyId && targetIds.has(r.id) ? updatedMap.get(r.id)! : r
      );

      if (changedData) {
        store.current = {
          ...store.current,
          rows: nextRows,
          updatedAt: nowIso,
          updatedBy: authCheck.email
        };
      }

      await writeOrderStore(store);
      const payload = buildOrderControlPayload(store);
      return {
        ok: true as const,
        resolvedCount,
        data: store.current,
        requests: payload.requests
      };
    });

    if ('errorStatus' in outcome && typeof outcome.errorStatus === 'number') {
      return res.status(outcome.errorStatus).json({ error: outcome.error });
    }

    return res.json({
      success: true,
      resolvedCount: outcome.resolvedCount,
      data: outcome.data,
      ...(outcome.historyItem ? { historyItem: outcome.historyItem } : {}),
      requests: outcome.requests
    });
  } catch {
    return res.status(500).json({ error: 'Falha ao processar solicitação de separação.' });
  }
});

// Public endpoint: save/update item shortage observation for a filled order (today or archived sheet, max 200 chars)
app.post('/api/order-control/shortage-note', async (req: Request, res: Response) => {
  const pedido = Number(req.body?.pedido);
  const clientDateKey = typeof req.body?.dateKey === 'string' ? req.body.dateKey.trim() : '';
  const targetHistoryId = typeof req.body?.historyId === 'string' ? req.body.historyId.trim() : '';
  const rawNote = typeof req.body?.note === 'string' ? req.body.note.trim() : '';

  if (!Number.isInteger(pedido) || pedido < 1 || pedido > 60) {
    return res.status(400).json({ error: 'Número do pedido inválido (deve ser entre 1 e 60).' });
  }
  if (!rawNote) {
    return res.status(400).json({ error: 'Digite a observação de falta de itens antes de confirmar.' });
  }
  if (rawNote.length > ORDER_SHORTAGE_NOTE_MAX_LENGTH) {
    return res.status(400).json({
      error: `A observação deve ter no máximo ${ORDER_SHORTAGE_NOTE_MAX_LENGTH} caracteres.`
    });
  }

  try {
    const outcome = await runWithOrderControlLock(async () => {
      const { store } = await ensureOrderRollover();

      let targetRows = store.current.rows;
      let targetDateKey = store.current.dateKey;
      let resolvedHistoryId: string | undefined;

      if (targetHistoryId) {
        const { latestArchived, activeOpenHistory } = getExposedHistoryMeta(store);
        const targetHist = store.history.find(
          h =>
            h.id === targetHistoryId &&
            (h.id === activeOpenHistory?.id || h.id === latestArchived?.id)
        );
        if (!targetHist) {
          return { errorStatus: 404 as const, error: 'Planilha arquivada não disponível para observações.' };
        }
        targetRows = targetHist.rows;
        targetDateKey = targetHist.dateKey;
        resolvedHistoryId = targetHist.id;
      } else if (clientDateKey && clientDateKey !== store.current.dateKey) {
        return { errorStatus: 409 as const, error: 'O dia virou após 00h. Atualize a página antes de enviar.' };
      }

      const row = targetRows[pedido - 1];
      if (!row || !row.cliente.trim()) {
        return { errorStatus: 400 as const, error: 'Este pedido não possui cliente preenchido.' };
      }

      const id = makeOrderRequestId(targetDateKey, pedido);
      const matchesExisting = (n: ServerOrderShortageNote) =>
        resolvedHistoryId
          ? n.historyId === resolvedHistoryId && n.pedido === pedido
          : !n.historyId && n.id === id;

      const nowIso = new Date().toISOString();
      const existing = store.shortageNotes.find(matchesExisting);
      const nextNote: ServerOrderShortageNote = {
        id,
        dateKey: targetDateKey,
        ...(resolvedHistoryId ? { historyId: resolvedHistoryId } : {}),
        pedido,
        cliente: row.cliente.trim().slice(0, 140).toUpperCase(),
        note: rawNote.slice(0, ORDER_SHORTAGE_NOTE_MAX_LENGTH),
        createdAt: existing ? existing.createdAt : nowIso,
        updatedAt: nowIso
      };

      store.shortageNotes = [
        ...store.shortageNotes.filter(n => !matchesExisting(n)),
        nextNote
      ].sort((a, b) => a.pedido - b.pedido);

      await writeOrderStore(store);
      const payload = buildOrderControlPayload(store);
      return {
        ok: true as const,
        shortageNote: nextNote,
        shortageNotes: resolvedHistoryId ? payload.archivedShortageNotes : payload.shortageNotes
      };
    });

    if ('errorStatus' in outcome && typeof outcome.errorStatus === 'number') {
      return res.status(outcome.errorStatus).json({ error: outcome.error });
    }

    return res.json({
      success: true,
      shortageNote: outcome.shortageNote,
      shortageNotes: outcome.shortageNotes
    });
  } catch {
    return res.status(500).json({ error: 'Falha ao salvar observação de falta de itens.' });
  }
});

// ADM-only endpoint: remove a shortage note once resolved
app.delete('/api/order-control/shortage-note/:pedido', async (req: Request, res: Response) => {
  const authCheck = await verifyAdminRequest(req);
  if (!authCheck.ok) {
    return res.status(authCheck.status).json({ error: authCheck.error });
  }

  const pedido = Number(req.params.pedido);
  const targetHistoryId = typeof req.query?.historyId === 'string'
    ? req.query.historyId.trim()
    : typeof req.body?.historyId === 'string'
    ? req.body.historyId.trim()
    : '';
  if (!Number.isInteger(pedido) || pedido < 1 || pedido > 60) {
    return res.status(400).json({ error: 'Número do pedido inválido.' });
  }

  try {
    const shortageNotes = await runWithOrderControlLock(async () => {
      const { store } = await ensureOrderRollover();
      if (targetHistoryId) {
        removeShortageNotesForPedidos(store, [pedido], undefined, targetHistoryId);
      } else {
        removeShortageNotesForPedidos(store, [pedido], store.current.dateKey);
      }
      await writeOrderStore(store);
      const payload = buildOrderControlPayload(store);
      return targetHistoryId ? payload.archivedShortageNotes : payload.shortageNotes;
    });
    return res.json({ success: true, shortageNotes });
  } catch {
    return res.status(500).json({ error: 'Falha ao remover observação de falta de itens.' });
  }
});

// ADM-only save endpoint
app.put('/api/order-control', async (req: Request, res: Response) => {
  const authCheck = await verifyAdminRequest(req);
  if (!authCheck.ok) {
    return res.status(authCheck.status).json({ error: authCheck.error });
  }

  try {
    const { notaAnterior = '', rows = [], dateKey: clientDateKey, patch } = req.body || {};
    const result = await runWithOrderControlLock(async () => {
      const { store, rolledOverFrom } = await ensureOrderRollover();
      const todayKey = getSaoPauloDateKey();

      if (clientDateKey && typeof clientDateKey === 'string' && clientDateKey !== todayKey) {
        return {
          conflictRollover: true as const,
          data: store.current,
          rolledOverFrom: clientDateKey
        };
      }

      const hasExplicitClearOp = (p: any): boolean => {
        if (!p || typeof p !== 'object') return false;
        const ops = p.type === 'batch' && Array.isArray(p.ops) ? p.ops : [p];
        return ops.some((op: any) => {
          if (!op || typeof op !== 'object') return false;
          if (op.type === 'clear_row') return true;
          if (op.type === 'nota' && !String(op.notaAnterior ?? '').trim()) return true;
          if (op.type === 'row' && op.fields && typeof op.fields === 'object') {
            if ('cliente' in op.fields && !String(op.fields.cliente ?? '').trim()) return true;
            if ('separador' in op.fields && !String(op.fields.separador ?? '').trim()) return true;
            if ('obs' in op.fields && !String(op.fields.obs ?? '').trim()) return true;
          }
          return false;
        });
      };

      const incomingRows = Array.isArray(rows) ? sanitizeOrderRows(rows) : null;
      const incomingNota = String(notaAnterior ?? '').slice(0, 120).toUpperCase();
      const isRowEmpty = (r?: ServerOrderRow) =>
        !r ||
        (!r.cliente.trim() && !r.separador.trim() && !String(r.obs ?? '').trim());

      if (patch && typeof patch === 'object' && typeof patch.type === 'string') {
        const serverHasContent = hasOrderDayContent(store.current);
        const incomingHasContent = Boolean(
          incomingRows &&
            hasOrderDayContent({
              ...store.current,
              notaAnterior: incomingNota,
              rows: incomingRows
            })
        );
        const explicitClear = hasExplicitClearOp(patch);

        // If the local server store is blank (e.g. restarted without .data file)
        // while the client has populated same-day rows, hydrate from the client first
        // so applying a single-row patch (like marking separado=true) never wipes client data.
        let nextRows =
          !serverHasContent && incomingHasContent && incomingRows
            ? incomingRows.map(r => ({ ...r }))
            : store.current.rows.map(r => ({ ...r }));
        let nextNota =
          !serverHasContent && incomingHasContent ? incomingNota : store.current.notaAnterior;
        let nextStatus =
          !serverHasContent && incomingHasContent
            ? sanitizeSheetStatus(req.body?.status) ?? store.current.status
            : store.current.status;

        const applyRowPatchOp = (idx: number, fields: Record<string, any>) => {
          const target = { ...nextRows[idx] };
          // Recover row base fields from client payload if server row is unexpectedly empty
          // and this patch is toggling a flag (separado/prioridade/digitando) rather than clearing text.
          const isTextClear =
            ('cliente' in fields && !String(fields.cliente ?? '').trim()) ||
            ('separador' in fields && !String(fields.separador ?? '').trim()) ||
            ('obs' in fields && !String(fields.obs ?? '').trim());
          if (!isTextClear && isRowEmpty(target) && incomingRows && !isRowEmpty(incomingRows[idx])) {
            const clientRow = incomingRows[idx];
            target.cliente = clientRow.cliente;
            target.separador = clientRow.separador;
            target.obs = clientRow.obs;
            target.prioridade = Boolean(clientRow.prioridade);
            target.digitando = Boolean(clientRow.digitando);
            target.separado = Boolean(clientRow.separado);
          }
          if ('cliente' in fields) {
            target.cliente = String(fields.cliente ?? '').slice(0, 140).toUpperCase();
          }
          if ('separador' in fields) {
            const nextSep = String(fields.separador ?? '').slice(0, 80).toUpperCase();
            target.separador = nextSep;
            if (!nextSep.trim() && !('separado' in fields)) {
              target.separado = false;
            }
          }
          if ('obs' in fields) {
            target.obs = String(fields.obs ?? '').slice(0, 120).toUpperCase();
          }
          if ('prioridade' in fields) {
            target.prioridade = Boolean(fields.prioridade);
          }
          if ('separado' in fields) {
            target.separado = Boolean(fields.separado);
          }
          if ('digitando' in fields) {
            target.digitando = Boolean(fields.digitando);
          }
          nextRows[idx] = target;
        };

        if (patch.type === 'row' && Number.isInteger(patch.index) && patch.index >= 0 && patch.index < nextRows.length && patch.fields && typeof patch.fields === 'object') {
          applyRowPatchOp(patch.index, patch.fields);
        } else if (patch.type === 'clear_row' && Number.isInteger(patch.index) && patch.index >= 0 && patch.index < nextRows.length) {
          nextRows[patch.index] = {
            pedido: patch.index + 1,
            cliente: '',
            separador: '',
            obs: '',
            prioridade: false,
            separado: false,
            digitando: false
          };
        } else if (patch.type === 'nota') {
          nextNota = String(patch.notaAnterior ?? '').slice(0, 120).toUpperCase();
        } else if (patch.type === 'status') {
          nextStatus = sanitizeSheetStatus(patch.status);
        } else if (patch.type === 'batch' && Array.isArray(patch.ops)) {
          for (const op of patch.ops) {
            if (!op || typeof op !== 'object') continue;
            if (op.type === 'row' && Number.isInteger(op.index) && op.index >= 0 && op.index < nextRows.length && op.fields && typeof op.fields === 'object') {
              applyRowPatchOp(op.index, op.fields);
            } else if (op.type === 'clear_row' && Number.isInteger(op.index) && op.index >= 0 && op.index < nextRows.length) {
              nextRows[op.index] = {
                pedido: op.index + 1,
                cliente: '',
                separador: '',
                obs: '',
                prioridade: false,
                separado: false,
                digitando: false
              };
            } else if (op.type === 'nota') {
              nextNota = String(op.notaAnterior ?? '').slice(0, 120).toUpperCase();
            } else if (op.type === 'status') {
              nextStatus = sanitizeSheetStatus(op.status);
            }
          }
        }

        const candidate: ServerOrderDay = {
          dateKey: todayKey,
          dateLabel: formatPtBrDateFromKey(todayKey),
          notaAnterior: nextNota,
          rows: nextRows,
          updatedAt: new Date().toISOString(),
          updatedBy: authCheck.email,
          ...(nextStatus ? { status: nextStatus } : {})
        };

        if (!explicitClear && !hasOrderDayContent(candidate) && (serverHasContent || incomingHasContent)) {
          return {
            conflictEmptyOverwrite: true as const,
            filledCount: Math.max(
              countFilledOrderRows(store.current.rows),
              incomingRows ? countFilledOrderRows(incomingRows) : 0
            )
          };
        }

        store.current = candidate;
      } else {
        const nextRows = incomingRows || sanitizeOrderRows(rows);
        const nextNota = incomingNota;
        const incomingHasContent = hasOrderDayContent({
          ...store.current,
          notaAnterior: nextNota,
          rows: nextRows
        });
        if (
          !incomingHasContent &&
          hasOrderDayContent(store.current) &&
          req.body?.allowEmptyOverwrite !== true
        ) {
          return {
            conflictEmptyOverwrite: true as const,
            filledCount: countFilledOrderRows(store.current.rows)
          };
        }
        const nextStatus = sanitizeSheetStatus(req.body?.status) ?? store.current.status;
        store.current = {
          dateKey: todayKey,
          dateLabel: formatPtBrDateFromKey(todayKey),
          notaAnterior: nextNota,
          rows: nextRows,
          updatedAt: new Date().toISOString(),
          updatedBy: authCheck.email,
          ...(nextStatus ? { status: nextStatus } : {})
        };
      }

      // Keep related requests/notes aligned with manually edited client descriptions
      syncRowClienteInRelatedRecords(store, store.current.rows, todayKey);

      // Clear stale pending requests and shortage notes for cleared rows (current day only)
      const pedidosToClearReq: number[] = [];
      const pedidosToClearNote: number[] = [];
      for (let i = 0; i < store.current.rows.length; i++) {
        const r = store.current.rows[i];
        if (!r.cliente.trim()) {
          pedidosToClearNote.push(r.pedido);
        }
        if (!r.cliente.trim() || r.separador.trim()) {
          pedidosToClearReq.push(r.pedido);
        }
      }
      if (pedidosToClearReq.length > 0) {
        removePendingRequestsForPedidos(store, pedidosToClearReq, todayKey);
      }
      if (pedidosToClearNote.length > 0) {
        removeShortageNotesForPedidos(store, pedidosToClearNote, todayKey);
      }

      await writeOrderStore(store);
      const payload = buildOrderControlPayload(store, rolledOverFrom);
      return {
        conflictRollover: false as const,
        ...payload
      };
    });

    if ('conflictEmptyOverwrite' in result && result.conflictEmptyOverwrite) {
      return res.status(409).json({
        error: `Salvamento vazio bloqueado: a planilha de hoje já possui ${result.filledCount} pedido(s) preenchido(s). Use "Arquivar e Limpar" para zerar a planilha.`,
        code: 'EMPTY_OVERWRITE_BLOCKED',
        filledCount: result.filledCount
      });
    }

    if (result.conflictRollover) {
      return res.status(409).json({
        error: 'O dia virou após 00h. A lista anterior foi arquivada no histórico e a nova planilha do dia foi carregada.',
        code: 'DAY_ROLLED_OVER',
        data: result.data,
        rolledOverFrom: result.rolledOverFrom
      });
    }

    return res.json({
      success: true,
      data: result.data,
      requests: result.requests,
      shortageNotes: result.shortageNotes,
      latestArchived: result.latestArchived,
      activeOpenHistory: result.activeOpenHistory,
      archivedRequests: result.archivedRequests,
      archivedShortageNotes: result.archivedShortageNotes,
      rolledOverFrom: result.rolledOverFrom
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'Falha ao salvar Controle de Pedidos.' });
  }
});

// ADM-only manual archive & clear
app.post('/api/order-control/archive', async (req: Request, res: Response) => {
  const authCheck = await verifyAdminRequest(req);
  if (!authCheck.ok) {
    return res.status(authCheck.status).json({ error: authCheck.error });
  }

  try {
    const requestedStatus = sanitizeSheetStatus(req.body?.status);
    const result = await runWithOrderControlLock(async () => {
      const { store } = await ensureOrderRollover();
      const todayKey = getSaoPauloDateKey();
      const filledCount = countFilledOrderRows(store.current.rows);

      if (hasOrderDayContent(store.current)) {
        const suffix = new Date().toLocaleTimeString('pt-BR', {
          timeZone: 'America/Sao_Paulo',
          hour: '2-digit',
          minute: '2-digit',
          second: '2-digit'
        });
        const entryId = store.history.some(h => h.id === store.current.dateKey)
          ? `${store.current.dateKey}_${Date.now()}`
          : store.current.dateKey;
        const entryStatus: ServerOrderSheetStatus =
          requestedStatus ?? (store.current.status === 'aberto' ? 'aberto' : 'concluido');
        if (entryStatus === 'aberto') {
          store.history = store.history.map(h =>
            h.status === 'aberto' ? { ...h, status: 'concluido' as const } : h
          );
        }
        const archiveEntry: ServerOrderHistoryEntry = {
          id: entryId,
          dateKey: store.current.dateKey,
          dateLabel: `${store.current.dateLabel || formatPtBrDateFromKey(store.current.dateKey)} (${suffix})`,
          notaAnterior: store.current.notaAnterior,
          rows: store.current.rows,
          updatedAt: store.current.updatedAt,
          updatedBy: store.current.updatedBy || authCheck.email,
          archivedAt: new Date().toISOString(),
          filledCount,
          status: entryStatus
        };
        store.history.unshift(archiveEntry);
        store.history = store.history.slice(0, 400);

        store.requests = store.requests.map(r =>
          !r.historyId && r.dateKey === store.current.dateKey ? { ...r, historyId: entryId } : r
        );
        store.shortageNotes = store.shortageNotes.map(n =>
          !n.historyId && n.dateKey === store.current.dateKey ? { ...n, historyId: entryId } : n
        );
      }

      store.current = {
        dateKey: todayKey,
        dateLabel: formatPtBrDateFromKey(todayKey),
        notaAnterior: '',
        rows: createEmptyOrderRows(60),
        updatedAt: new Date().toISOString(),
        updatedBy: authCheck.email
      };

      const allowedKeys = getAllowedOrderDateKeys(store);
      store.requests = store.requests.filter(r => allowedKeys.has(r.dateKey));
      store.shortageNotes = store.shortageNotes.filter(n => allowedKeys.has(n.dateKey));

      await writeOrderStore(store);
      return { store, payload: buildOrderControlPayload(store) };
    });

    return res.json({
      success: true,
      data: result.store.current,
      history: result.store.history,
      requests: result.payload.requests,
      shortageNotes: result.payload.shortageNotes,
      latestArchived: result.payload.latestArchived,
      activeOpenHistory: result.payload.activeOpenHistory,
      archivedRequests: result.payload.archivedRequests,
      archivedShortageNotes: result.payload.archivedShortageNotes
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'Falha ao arquivar lista atual.' });
  }
});

// ADM-only quick register from Search into next available slot (1..60)
app.post('/api/order-control/register', async (req: Request, res: Response) => {
  const authCheck = await verifyAdminRequest(req);
  if (!authCheck.ok) {
    return res.status(authCheck.status).json({ error: authCheck.error });
  }

  const rawCode = String(req.body?.code ?? '').trim().toUpperCase();
  const rawName = String(req.body?.name ?? '').trim().toUpperCase();
  const rawSeparador = String(req.body?.separador ?? '').trim().toUpperCase();
  const rawPrioridade = Boolean(req.body?.prioridade);
  const rawDigitando = Boolean(req.body?.digitando);
  const rawObs = String(req.body?.obs ?? '').trim().toUpperCase();

  if (!rawName) {
    return res.status(400).json({ error: 'Nome do cliente é obrigatório para registrar na lista.' });
  }

  const clienteText = (rawCode ? `${rawCode} - ${rawName}` : rawName).slice(0, 140);
  // While marked as "em digitação", keep separator empty so the queue order remains intact
  const separadorText = rawDigitando ? '' : rawSeparador.slice(0, 80);
  const obsText = rawObs.slice(0, 120);

  try {
    const result = await runWithOrderControlLock(async () => {
      const { store, rolledOverFrom } = await ensureOrderRollover();
      const slotIdx = store.current.rows.findIndex(
        r =>
          r.cliente.trim() === '' &&
          r.separador.trim() === '' &&
          String(r.obs ?? '').trim() === ''
      );

      if (slotIdx === -1) {
        return { full: true as const, data: store.current, rolledOverFrom };
      }

      const nextRows = [...store.current.rows];
      nextRows[slotIdx] = {
        pedido: slotIdx + 1,
        cliente: clienteText,
        separador: separadorText,
        obs: obsText,
        prioridade: rawPrioridade,
        separado: false,
        digitando: rawDigitando
      };

      store.current = {
        ...store.current,
        rows: nextRows,
        updatedAt: new Date().toISOString(),
        updatedBy: authCheck.email
      };

      await writeOrderStore(store);
      return {
        full: false as const,
        assignedPedido: slotIdx + 1,
        clienteText,
        data: store.current,
        rolledOverFrom
      };
    });

    if (result.full) {
      return res.status(400).json({
        error: 'A lista de Controle de Pedidos já está com todas as 60 linhas preenchidas hoje.'
      });
    }

    return res.json({
      success: true,
      assignedPedido: result.assignedPedido,
      clienteText: result.clienteText,
      data: result.data,
      rolledOverFrom: result.rolledOverFrom
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'Falha ao registrar cliente na lista de Controle de Pedidos.' });
  }
});

// ADM-only history listing
app.get('/api/order-control/history', async (req: Request, res: Response) => {
  const authCheck = await verifyAdminRequest(req);
  if (!authCheck.ok) {
    return res.status(authCheck.status).json({ error: authCheck.error });
  }

  try {
    const result = await runWithOrderControlLock(() => ensureOrderRollover());
    return res.json({
      success: true,
      history: result.store.history,
      rolledOverFrom: result.rolledOverFrom
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'Falha ao carregar histórico de pedidos.' });
  }
});

// ADM-only update history item (rows, notaAnterior, dateKey/dateLabel, status)
app.put('/api/order-control/history/:id', async (req: Request, res: Response) => {
  const authCheck = await verifyAdminRequest(req);
  if (!authCheck.ok) {
    return res.status(authCheck.status).json({ error: authCheck.error });
  }

  const targetId = String(req.params.id || '').trim();
  if (!targetId) {
    return res.status(400).json({ error: 'ID do histórico é obrigatório.' });
  }

  try {
    const result = await runWithOrderControlLock(async () => {
      const { store } = await ensureOrderRollover();
      const idx = store.history.findIndex(h => h.id === targetId);
      if (idx === -1) {
        return null;
      }

      const existing = store.history[idx];
      const nextRows = sanitizeOrderRows(req.body?.rows ?? existing.rows);
      const nextNota = String(req.body?.notaAnterior ?? existing.notaAnterior ?? '')
        .slice(0, 120)
        .toUpperCase();
      const rawDateKey = typeof req.body?.dateKey === 'string' ? req.body.dateKey.trim() : '';
      const nextDateKey = /^\d{4}-\d{2}-\d{2}$/.test(rawDateKey) ? rawDateKey : existing.dateKey;
      const rawDateLabel = typeof req.body?.dateLabel === 'string' ? req.body.dateLabel.trim().slice(0, 40) : '';
      const nextDateLabel = rawDateLabel
        ? rawDateLabel
        : nextDateKey !== existing.dateKey
        ? formatPtBrDateFromKey(nextDateKey)
        : existing.dateLabel;
      const nextStatus: ServerOrderSheetStatus =
        sanitizeSheetStatus(req.body?.status) ?? (existing.status === 'aberto' ? 'aberto' : 'concluido');

      if (nextStatus === 'aberto') {
        store.history = store.history.map((h, i) =>
          i !== idx && h.status === 'aberto' ? { ...h, status: 'concluido' as const } : h
        );
      }

      const updatedItem: ServerOrderHistoryEntry = {
        ...existing,
        dateKey: nextDateKey,
        dateLabel: nextDateLabel,
        notaAnterior: nextNota,
        rows: nextRows,
        status: nextStatus,
        filledCount: countFilledOrderRows(nextRows),
        updatedAt: new Date().toISOString(),
        updatedBy: authCheck.email
      };

      store.history[idx] = updatedItem;
      if (nextDateKey !== existing.dateKey) {
        store.requests = store.requests.map(r =>
          r.historyId === targetId
            ? { ...r, dateKey: nextDateKey, id: makeOrderRequestId(nextDateKey, r.pedido) }
            : r
        );
        store.shortageNotes = store.shortageNotes.map(n =>
          n.historyId === targetId
            ? { ...n, dateKey: nextDateKey, id: makeOrderRequestId(nextDateKey, n.pedido) }
            : n
        );
      }

      // Keep related requests/notes aligned with manually edited client descriptions
      syncRowClienteInRelatedRecords(store, nextRows, nextDateKey, targetId);

      // Clear stale pending requests and shortage notes for cleared rows of this archived sheet
      const pedidosToClearReq: number[] = [];
      const pedidosToClearNote: number[] = [];
      for (let i = 0; i < nextRows.length; i++) {
        const r = nextRows[i];
        if (!r.cliente.trim()) pedidosToClearNote.push(r.pedido);
        if (!r.cliente.trim() || r.separador.trim()) pedidosToClearReq.push(r.pedido);
      }
      if (pedidosToClearReq.length > 0) {
        removePendingRequestsForPedidos(store, pedidosToClearReq, undefined, targetId);
      }
      if (pedidosToClearNote.length > 0) {
        removeShortageNotesForPedidos(store, pedidosToClearNote, undefined, targetId);
      }

      await writeOrderStore(store);
      const payload = buildOrderControlPayload(store);
      return {
        item: updatedItem,
        history: store.history,
        latestArchived: payload.latestArchived,
        activeOpenHistory: payload.activeOpenHistory,
        archivedRequests: payload.archivedRequests,
        archivedShortageNotes: payload.archivedShortageNotes
      };
    });

    if (!result) {
      return res.status(404).json({ error: 'Registro não encontrado no histórico.' });
    }

    return res.json({
      success: true,
      item: result.item,
      history: result.history,
      latestArchived: result.latestArchived,
      activeOpenHistory: result.activeOpenHistory,
      archivedRequests: result.archivedRequests,
      archivedShortageNotes: result.archivedShortageNotes
    });
  } catch (err: any) {
    return res.status(500).json({ error: 'Falha ao atualizar registro do histórico.' });
  }
});

// ADM-only quick toggle for archived sheet open/completed status
app.post('/api/order-control/history/:id/status', async (req: Request, res: Response) => {
  const authCheck = await verifyAdminRequest(req);
  if (!authCheck.ok) {
    return res.status(authCheck.status).json({ error: authCheck.error });
  }

  const targetId = String(req.params.id || '').trim();
  const nextStatus = sanitizeSheetStatus(req.body?.status);
  if (!targetId) {
    return res.status(400).json({ error: 'ID do histórico é obrigatório.' });
  }
  if (!nextStatus) {
    return res.status(400).json({ error: 'Status inválido. Use "aberto" ou "concluido".' });
  }

  try {
    const result = await runWithOrderControlLock(async () => {
      const { store } = await ensureOrderRollover();
      const idx = store.history.findIndex(h => h.id === targetId);
      if (idx === -1) return null;

      if (nextStatus === 'aberto') {
        store.history = store.history.map((h, i) =>
          i !== idx && h.status === 'aberto' ? { ...h, status: 'concluido' as const } : h
        );
      }

      const updatedItem: ServerOrderHistoryEntry = {
        ...store.history[idx],
        status: nextStatus,
        updatedAt: new Date().toISOString(),
        updatedBy: authCheck.email
      };
      store.history[idx] = updatedItem;
      await writeOrderStore(store);
      const payload = buildOrderControlPayload(store);
      return {
        item: updatedItem,
        history: store.history,
        latestArchived: payload.latestArchived,
        activeOpenHistory: payload.activeOpenHistory,
        archivedRequests: payload.archivedRequests,
        archivedShortageNotes: payload.archivedShortageNotes
      };
    });

    if (!result) {
      return res.status(404).json({ error: 'Registro não encontrado no histórico.' });
    }

    return res.json({
      success: true,
      item: result.item,
      history: result.history,
      latestArchived: result.latestArchived,
      activeOpenHistory: result.activeOpenHistory,
      archivedRequests: result.archivedRequests,
      archivedShortageNotes: result.archivedShortageNotes
    });
  } catch {
    return res.status(500).json({ error: 'Falha ao alterar status da planilha arquivada.' });
  }
});

// ADM-only delete history item
app.delete('/api/order-control/history/:id', async (req: Request, res: Response) => {
  const authCheck = await verifyAdminRequest(req);
  if (!authCheck.ok) {
    return res.status(authCheck.status).json({ error: authCheck.error });
  }

  const targetId = String(req.params.id || '').trim();
  if (!targetId) {
    return res.status(400).json({ error: 'ID do histórico é obrigatório.' });
  }

  try {
    const history = await runWithOrderControlLock(async () => {
      const { store } = await ensureOrderRollover();
      store.history = store.history.filter(h => h.id !== targetId);
      await writeOrderStore(store);
      return store.history;
    });
    return res.json({ success: true, history });
  } catch (err: any) {
    return res.status(500).json({ error: 'Falha ao excluir registro do histórico.' });
  }
});

// -------------------------------------------------------------
// 3B. DELIVERY ROUTES: GEOCODING (OSM/BRASILAPI) & OSRM ROUTING
// -------------------------------------------------------------
interface GeoCacheEntry {
  lat: number;
  lng: number;
  resolvedAddress: string;
  source: string;
  cep?: string;
  address?: string;
  bairro?: string;
  cidade?: string;
  uf?: string;
  ts: number;
}

const routeGeoCache = new Map<string, GeoCacheEntry>();
const GEO_CACHE_TTL_MS = 1000 * 60 * 60 * 24; // 24h
const OSM_USER_AGENT = 'SuperfacilAtacado-RotasEntrega/1.0 (contato@superfacil.local)';

function haversineMeters(lat1: number, lon1: number, lat2: number, lon2: number): number {
  const R = 6371000;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.atan2(Math.sqrt(a), Math.sqrt(1 - a));
}

function normalizeNominatimCoord(item: any): { lat: number; lng: number; displayName: string } | null {
  const lat = Number(item?.lat);
  const lng = Number(item?.lon);
  if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
  return { lat, lng, displayName: String(item?.display_name || '') };
}

interface NominatimCandidate {
  lat: number;
  lng: number;
  displayName: string;
  address: Record<string, any>;
}

function normGeoText(v: unknown): string {
  return String(v ?? '')
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9\s]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function isSpecialRangeCep(cepDigits: string): boolean {
  if (cepDigits.length !== 8) return false;
  const suffix = Number.parseInt(cepDigits.slice(5), 10);
  // Brazilian special / large-receiver / PO box / condo / range CEPs (900-999)
  // and generic city CEPs (000)
  return suffix >= 900 || suffix === 0;
}

function scoreNominatimCandidate(
  cand: NominatimCandidate,
  target: { cep: string; endereco: string; bairro: string; cidade: string; uf: string }
): number {
  const addr = cand.address || {};
  const disp = normGeoText(cand.displayName);
  const candCity = normGeoText(addr.city || addr.town || addr.village || addr.municipality || '');
  const candState = normGeoText(addr.state || '');
  const candStateCode = normGeoText(addr['ISO3166-2-lvl4'] ? String(addr['ISO3166-2-lvl4']).replace(/^br-/i, '') : '');
  const candSuburb = normGeoText(addr.suburb || addr.neighbourhood || addr.quarter || addr.city_district || addr.district || '');
  const candRoad = normGeoText(addr.road || addr.pedestrian || '');
  const candPostcode = String(addr.postcode || '').replace(/\D/g, '');

  const tCity = normGeoText(target.cidade);
  const tBairro = normGeoText(target.bairro);
  const tUf = normGeoText(target.uf);
  const tRoad = normGeoText(
    target.endereco
      .replace(/\b(?:KM|LOTE|LT|QD|QUADRA|SALA|SL|APT|APTO|LOJA|LJ|N|NO|NUM|NUMERO)\b.*$/i, '')
      .replace(/\d+/g, '')
  );

  let score = 0;

  // Reject wrong UF when known and clearly different
  if (tUf && candStateCode && candStateCode !== tUf) {
    return -100;
  }
  if (tUf && (candStateCode === tUf || disp.includes(tUf))) {
    score += 10;
  }

  // City match is critical to avoid similar CEPs across neighboring cities
  if (tCity) {
    const cityMatches =
      (candCity && (candCity === tCity || candCity.includes(tCity) || tCity.includes(candCity))) ||
      disp.includes(tCity);
    if (!cityMatches) return -50;
    score += 45;
  }

  // Bairro match is key for disambiguating 900-999 range CEPs
  if (tBairro) {
    const bairroWords = tBairro.split(' ').filter(w => w.length >= 3);
    const exactBairro =
      (candSuburb && (candSuburb === tBairro || candSuburb.includes(tBairro) || tBairro.includes(candSuburb))) ||
      disp.includes(tBairro);
    if (exactBairro) {
      score += 40;
    } else if (bairroWords.length > 0 && bairroWords.every(w => candSuburb.includes(w) || disp.includes(w))) {
      score += 28;
    } else if (candSuburb) {
      // Returned a different specific neighborhood — penalize
      score -= 22;
    }
  }

  // Street match
  if (tRoad && tRoad.length >= 4) {
    const roadWords = tRoad.split(' ').filter(w => w.length >= 3 && !['rua', 'avenida', 'travessa', 'estrada', 'rodovia'].includes(w));
    if (candRoad && (candRoad.includes(tRoad) || tRoad.includes(candRoad))) {
      score += 35;
    } else if (roadWords.length > 0 && roadWords.every(w => candRoad.includes(w) || disp.includes(w))) {
      score += 24;
    }
  }

  // Postcode match (exact 8 digits strongest; 5-digit prefix only mild bonus)
  if (target.cep.length === 8 && candPostcode.length === 8) {
    if (candPostcode === target.cep) {
      score += 30;
    } else if (candPostcode.slice(0, 5) === target.cep.slice(0, 5)) {
      // Same CEP prefix (e.g. 59100-xxx) — helpful only when city/bairro also matched
      score += isSpecialRangeCep(target.cep) ? 8 : 12;
    } else {
      score -= 10;
    }
  }

  // Slight bonus if state name appears in display name when ISO code missing
  if (!candStateCode && tUf && candState.length > 0) {
    score += 1;
  }

  return score;
}

async function queryNominatimCandidates(params: Record<string, string>): Promise<NominatimCandidate[]> {
  try {
    const qs = new URLSearchParams({
      format: 'jsonv2',
      addressdetails: '1',
      limit: '5',
      countrycodes: 'br',
      'accept-language': 'pt-BR',
      ...params
    });
    const res = await fetch(`https://nominatim.openstreetmap.org/search?${qs.toString()}`, {
      headers: {
        'User-Agent': OSM_USER_AGENT,
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(9000)
    });
    if (!res.ok) return [];
    const json = await res.json();
    if (!Array.isArray(json) || json.length === 0) return [];
    return json
      .map((item: any) => {
        const lat = Number(item?.lat);
        const lng = Number(item?.lon);
        if (!Number.isFinite(lat) || !Number.isFinite(lng)) return null;
        return {
          lat,
          lng,
          displayName: String(item?.display_name || ''),
          address: item?.address && typeof item.address === 'object' ? item.address : {}
        };
      })
      .filter((x): x is NominatimCandidate => Boolean(x));
  } catch {
    return [];
  }
}

app.get('/api/routes/geocode', async (req: Request, res: Response) => {
  try {
    let cep = String(req.query.cep || '').replace(/\D/g, '').slice(0, 8);
    let endereco = String(req.query.endereco || '').trim();
    let bairro = String(req.query.bairro || '').trim();
    let cidade = String(req.query.cidade || '').trim();
    let uf = String(req.query.uf || '').trim().toUpperCase();
    const cnpj = String(req.query.cnpj || '').replace(/\D/g, '');
    const freeQuery = String(req.query.q || '').trim();

    if (!cep && !endereco && !cidade && !freeQuery && cnpj.length !== 14) {
      return res.status(400).json({ error: 'Informe CEP, endereço, cidade ou CNPJ para localizar no mapa.' });
    }

    const cacheKey = `v2|${cep}|${endereco.toLowerCase()}|${bairro.toLowerCase()}|${cidade.toLowerCase()}|${uf}|${cnpj}|${freeQuery.toLowerCase()}`;
    const cached = routeGeoCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < GEO_CACHE_TTL_MS) {
      return res.json({ success: true, found: true, cached: true, ...cached });
    }

    const specialCep = isSpecialRangeCep(cep);

    // Step 1: If missing CEP or address, enrich from CNPJ via BrasilAPI / MinhaReceita
    if (cep.length !== 8 && !endereco && cnpj.length === 14) {
      const cnpjRes = await fetchJsonWithTimeout(`https://brasilapi.com.br/api/cnpj/v1/${cnpj}`, {}, 7000);
      const data = cnpjRes.ok
        ? cnpjRes.data
        : (await fetchJsonWithTimeout(`https://minhareceita.org/${cnpj}`, {}, 7000)).data;
      if (data && typeof data === 'object') {
        const fetchedCep = String(data.cep || '').replace(/\D/g, '').slice(0, 8);
        if (fetchedCep.length === 8) cep = fetchedCep;
        const streetParts = [data.descricao_tipo_de_logradouro, data.logradouro, data.numero]
          .map(x => String(x || '').trim())
          .filter(Boolean);
        if (streetParts.length && !endereco) endereco = streetParts.join(' ');
        if (data.bairro && !bairro) bairro = String(data.bairro).trim();
        if (data.municipio && !cidade) cidade = String(data.municipio).trim();
        if (data.uf && !uf) uf = String(data.uf).trim().toUpperCase();
      }
    }

    // Step 2: Enrich missing fields from BrasilAPI CEP v2 + ViaCEP (preserving user-entered Bairro/Cidade/Endereço)
    let brasilApiLatLng: { lat: number; lng: number } | null = null;
    let cepLookupCity = '';
    let cepLookupBairro = '';
    if (cep.length === 8) {
      const brCep = await fetchJsonWithTimeout(`https://brasilapi.com.br/api/cep/v2/${cep}`, {}, 7000);
      if (brCep.ok && brCep.data && typeof brCep.data === 'object') {
        cepLookupCity = String(brCep.data.city || '').trim();
        cepLookupBairro = String(brCep.data.neighborhood || '').trim();
        const cityAgrees =
          !cidade ||
          !cepLookupCity ||
          normGeoText(cidade) === normGeoText(cepLookupCity) ||
          normGeoText(cidade).includes(normGeoText(cepLookupCity)) ||
          normGeoText(cepLookupCity).includes(normGeoText(cidade));
        const bairroAgrees =
          !bairro ||
          !cepLookupBairro ||
          normGeoText(bairro) === normGeoText(cepLookupBairro) ||
          normGeoText(bairro).includes(normGeoText(cepLookupBairro)) ||
          normGeoText(cepLookupBairro).includes(normGeoText(bairro));
        if (!endereco && brCep.data.street && cityAgrees && bairroAgrees) {
          endereco = String(brCep.data.street).trim();
        }
        if (!bairro && cepLookupBairro) bairro = cepLookupBairro;
        if (!cidade && cepLookupCity) cidade = cepLookupCity;
        if (!uf && brCep.data.state) uf = String(brCep.data.state).trim().toUpperCase();
        const coords = brCep.data.location?.coordinates;
        const lat = Number(coords?.latitude);
        const lng = Number(coords?.longitude);
        // Only trust BrasilAPI coords if they match the client's Bairro/Cidade (and avoid generic range CEPs)
        if (Number.isFinite(lat) && Number.isFinite(lng) && (lat !== 0 || lng !== 0) && cityAgrees && bairroAgrees) {
          brasilApiLatLng = { lat, lng };
        }
      }
      if (!endereco || !bairro || !cidade) {
        const viaCep = await fetchJsonWithTimeout(`https://viacep.com.br/ws/${cep}/json/`, {}, 6000);
        if (viaCep.ok && viaCep.data && !viaCep.data.erro) {
          const viaCity = String(viaCep.data.localidade || '').trim();
          const viaBairro = String(viaCep.data.bairro || '').trim();
          const viaCityAgrees =
            !cidade ||
            !viaCity ||
            normGeoText(cidade) === normGeoText(viaCity) ||
            normGeoText(cidade).includes(normGeoText(viaCity)) ||
            normGeoText(viaCity).includes(normGeoText(cidade));
          const viaBairroAgrees =
            !bairro ||
            !viaBairro ||
            normGeoText(bairro) === normGeoText(viaBairro) ||
            normGeoText(bairro).includes(normGeoText(viaBairro)) ||
            normGeoText(viaBairro).includes(normGeoText(bairro));
          if (!endereco && viaCep.data.logradouro && viaCityAgrees && viaBairroAgrees) {
            endereco = String(viaCep.data.logradouro).trim();
          }
          if (!bairro && viaBairro) bairro = viaBairro;
          if (!cidade && viaCity) cidade = viaCity;
          if (!uf && viaCep.data.uf) uf = String(viaCep.data.uf).trim().toUpperCase();
        }
      }
    }

    // Step 3: Progressive Nominatim OSM queries ALWAYS prioritizing combined Address + Bairro + Cidade + CEP
    // and scoring candidates strictly against Cidade + Bairro + Rua + UF + CEP
    const cleanEndereco = endereco.replace(/\b(?:KM|LOTE|LT|QD|QUADRA|SALA|SL|APT|APTO|LOJA|LJ)\b.*$/i, '').trim();
    const formattedCep = cep.length === 8 ? `${cep.slice(0, 5)}-${cep.slice(5)}` : '';
    const target = { cep, endereco, bairro, cidade, uf };

    const attempts: Array<{ params: Record<string, string>; label: string; minScore: number }> = [];
    if (freeQuery) {
      attempts.push({ params: { q: `${freeQuery}, Brasil` }, label: 'openstreetmap-busca', minScore: 0 });
    }
    if (endereco && bairro && cidade) {
      attempts.push({
        params: {
          q: [cleanEndereco || endereco, bairro, cidade, uf, 'Brasil'].filter(Boolean).join(', ')
        },
        label: 'endereco-bairro-cidade',
        minScore: 60
      });
    }
    if (endereco && cidade) {
      attempts.push({
        params: {
          q: [endereco, bairro, cidade, uf, formattedCep, 'Brasil'].filter(Boolean).join(', ')
        },
        label: 'endereco-completo-cep',
        minScore: 55
      });
    }
    if (formattedCep && bairro && cidade) {
      // Combined CEP + Bairro + Cidade query prevents jumping to a similar/range CEP (e.g. 900-998) in another neighborhood
      attempts.push({
        params: {
          q: [formattedCep, bairro, cidade, uf, 'Brasil'].filter(Boolean).join(', ')
        },
        label: 'cep-bairro-cidade',
        minScore: 65
      });
    }
    if (bairro && cidade) {
      attempts.push({
        params: {
          q: [bairro, cidade, uf, 'Brasil'].filter(Boolean).join(', ')
        },
        label: specialCep ? 'cep-especial-bairro-cidade' : 'bairro-cidade',
        minScore: 50
      });
    }
    if (formattedCep && cidade && !specialCep) {
      attempts.push({
        params: { postalcode: formattedCep, city: cidade, ...(uf ? { state: uf } : {}) },
        label: 'cep-cidade',
        minScore: 45
      });
    }
    if (cidade) {
      attempts.push({
        params: { q: [cidade, uf, 'Brasil'].filter(Boolean).join(', ') },
        label: 'cidade',
        minScore: 25
      });
    }

    let bestCandidate: { cand: NominatimCandidate; score: number; label: string } | null = null;

    // For normal (non-900..999) CEPs with exact BrasilAPI coords and no street number override, keep fast path
    if (brasilApiLatLng && !specialCep && !/\d/.test(endereco)) {
      bestCandidate = {
        cand: {
          lat: brasilApiLatLng.lat,
          lng: brasilApiLatLng.lng,
          displayName: [endereco, bairro, cidade, uf, formattedCep].filter(Boolean).join(', ') || `CEP ${formattedCep}`,
          address: {}
        },
        score: 95,
        label: 'brasilapi-cep-validado'
      };
    } else {
      for (const attempt of attempts.slice(0, 6)) {
        const candidates = await queryNominatimCandidates(attempt.params);
        if (!candidates.length) continue;

        for (const cand of candidates) {
          const score = scoreNominatimCandidate(cand, target);
          if (score >= attempt.minScore && (!bestCandidate || score > bestCandidate.score)) {
            bestCandidate = { cand, score, label: attempt.label };
          }
        }

        // Stop early once we have a high-confidence match matching city + bairro/street
        if (bestCandidate && bestCandidate.score >= 90) {
          break;
        }
      }

      if (!bestCandidate && brasilApiLatLng) {
        bestCandidate = {
          cand: {
            lat: brasilApiLatLng.lat,
            lng: brasilApiLatLng.lng,
            displayName: [endereco, bairro, cidade, uf, formattedCep].filter(Boolean).join(', ') || `CEP ${formattedCep}`,
            address: {}
          },
          score: 50,
          label: 'brasilapi-cep'
        };
      }
    }

    const found = bestCandidate
      ? { lat: bestCandidate.cand.lat, lng: bestCandidate.cand.lng, displayName: bestCandidate.cand.displayName }
      : null;
    const source = bestCandidate ? bestCandidate.label : 'openstreetmap';

    if (!found) {
      return res.json({
        success: true,
        found: false,
        cep: formattedCep,
        address: endereco,
        bairro,
        cidade,
        uf,
        error: 'Localização não encontrada no mapa. Verifique CEP, bairro e cidade ou clique em "No mapa".'
      });
    }

    const entry: GeoCacheEntry = {
      lat: found.lat,
      lng: found.lng,
      resolvedAddress: found.displayName,
      source,
      cep: formattedCep,
      address: endereco,
      bairro,
      cidade,
      uf,
      ts: Date.now()
    };
    routeGeoCache.set(cacheKey, entry);
    if (routeGeoCache.size > 1500) {
      const oldestKey = routeGeoCache.keys().next().value;
      if (oldestKey) routeGeoCache.delete(oldestKey);
    }

    return res.json({ success: true, found: true, cached: false, ...entry });
  } catch (err: any) {
    return res.status(500).json({ error: 'Falha ao geocodificar endereço: ' + (err?.message || err) });
  }
});

app.get('/api/routes/reverse-geocode', async (req: Request, res: Response) => {
  try {
    const lat = Number(req.query.lat);
    const lng = Number(req.query.lng);
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -90 || lat > 90 || lng < -180 || lng > 180) {
      return res.status(400).json({ error: 'Coordenadas inválidas.' });
    }

    const cacheKey = `rev:${lat.toFixed(5)},${lng.toFixed(5)}`;
    const cached = routeGeoCache.get(cacheKey);
    if (cached && Date.now() - cached.ts < GEO_CACHE_TTL_MS) {
      return res.json({ success: true, found: true, cached: true, ...cached });
    }

    const qs = new URLSearchParams({
      format: 'jsonv2',
      lat: String(lat),
      lon: String(lng),
      addressdetails: '1',
      zoom: '18',
      'accept-language': 'pt-BR'
    });

    const osmRes = await fetch(`https://nominatim.openstreetmap.org/reverse?${qs.toString()}`, {
      headers: {
        'User-Agent': OSM_USER_AGENT,
        Accept: 'application/json'
      },
      signal: AbortSignal.timeout(9000)
    });

    if (!osmRes.ok) {
      return res.json({ success: true, found: false, lat, lng, error: 'Não foi possível identificar o endereço neste ponto.' });
    }

    const json = await osmRes.json();
    const addr = json?.address || {};
    const rawCep = String(addr.postcode || '').replace(/\D/g, '').slice(0, 8);
    const formattedCep = rawCep.length === 8 ? `${rawCep.slice(0, 5)}-${rawCep.slice(5)}` : '';
    const road = String(addr.road || addr.pedestrian || addr.residential || addr.footway || '').trim();
    const houseNumber = String(addr.house_number || '').trim();
    const streetAddress = [road, houseNumber].filter(Boolean).join(', ');
    const bairro = String(addr.suburb || addr.neighbourhood || addr.quarter || addr.city_district || '').trim();
    const cidade = String(addr.city || addr.town || addr.village || addr.municipality || '').trim();
    const ufRaw = String(addr['ISO3166-2-lvl4'] || '').replace(/^BR-/i, '').trim().toUpperCase();
    const uf = /^[A-Z]{2}$/.test(ufRaw) ? ufRaw : String(addr.state_code || '').trim().toUpperCase().slice(0, 2);

    const entry: GeoCacheEntry = {
      lat,
      lng,
      resolvedAddress: String(json?.display_name || ''),
      source: 'openstreetmap-reverse',
      cep: formattedCep,
      address: streetAddress,
      bairro,
      cidade,
      uf,
      ts: Date.now()
    };

    routeGeoCache.set(cacheKey, entry);
    if (routeGeoCache.size > 1500) {
      const oldestKey = routeGeoCache.keys().next().value;
      if (oldestKey) routeGeoCache.delete(oldestKey);
    }

    return res.json({ success: true, found: true, cached: false, ...entry });
  } catch (err: any) {
    return res.status(500).json({ error: 'Falha ao consultar endereço do ponto: ' + (err?.message || err) });
  }
});

function buildStraightFallback(points: Array<{ lat: number; lng: number }>) {
  let totalDist = 0;
  const legs: Array<{ distanceMeters: number; durationSeconds: number }> = [];
  for (let i = 0; i < points.length - 1; i++) {
    const d = haversineMeters(points[i].lat, points[i].lng, points[i + 1].lat, points[i + 1].lng);
    totalDist += d;
    legs.push({ distanceMeters: Math.round(d), durationSeconds: Math.round((d / 1000 / 35) * 3600) });
  }
  return {
    coordinates: points.map(p => [p.lat, p.lng] as [number, number]),
    distanceMeters: Math.round(totalDist),
    durationSeconds: Math.round((totalDist / 1000 / 35) * 3600),
    isFallback: true,
    legs
  };
}

app.post('/api/routes/calculate', async (req: Request, res: Response) => {
  const rawPoints = Array.isArray(req.body?.points) ? req.body.points : [];
  const points = rawPoints
    .map((p: any) => ({ lat: Number(p?.lat), lng: Number(p?.lng) }))
    .filter((p: { lat: number; lng: number }) => Number.isFinite(p.lat) && Number.isFinite(p.lng))
    .slice(0, 60);

  if (points.length < 2) {
    return res.status(400).json({ error: 'Informe ao menos 2 pontos com coordenadas para calcular a rota.' });
  }

  try {
    const coordStr = points.map((p: { lat: number; lng: number }) => `${p.lng},${p.lat}`).join(';');
    const osrmUrl = `https://router.project-osrm.org/route/v1/driving/${coordStr}?overview=full&geometries=geojson&steps=false`;
    const osrmRes = await fetch(osrmUrl, {
      headers: { 'User-Agent': OSM_USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(10000)
    });

    if (osrmRes.ok) {
      const json = await osrmRes.json();
      const route = json?.routes?.[0];
      if (route && Array.isArray(route.geometry?.coordinates)) {
        const coordinates: Array<[number, number]> = route.geometry.coordinates.map(
          (pair: [number, number]) => [Number(pair[1]), Number(pair[0])]
        );
        const legs = Array.isArray(route.legs)
          ? route.legs.map((leg: any) => ({
              distanceMeters: Math.round(Number(leg?.distance || 0)),
              durationSeconds: Math.round(Number(leg?.duration || 0))
            }))
          : [];
        return res.json({
          success: true,
          route: {
            coordinates,
            distanceMeters: Math.round(Number(route.distance || 0)),
            durationSeconds: Math.round(Number(route.duration || 0)),
            isFallback: false,
            legs
          }
        });
      }
    }

    return res.json({ success: true, route: buildStraightFallback(points) });
  } catch {
    return res.json({ success: true, route: buildStraightFallback(points) });
  }
});

app.post('/api/routes/optimize', async (req: Request, res: Response) => {
  const rawPoints = Array.isArray(req.body?.points) ? req.body.points : [];
  const points = rawPoints
    .map((p: any) => ({ lat: Number(p?.lat), lng: Number(p?.lng) }))
    .filter((p: { lat: number; lng: number }) => Number.isFinite(p.lat) && Number.isFinite(p.lng))
    .slice(0, 50);

  if (points.length < 3) {
    return res.json({
      success: true,
      order: points.map((_: unknown, idx: number) => idx),
      isFallback: false
    });
  }

  try {
    const coordStr = points.map((p: { lat: number; lng: number }) => `${p.lng},${p.lat}`).join(';');
    const tripUrl = `https://router.project-osrm.org/trip/v1/driving/${coordStr}?source=first&roundtrip=false&overview=false`;
    const osrmRes = await fetch(tripUrl, {
      headers: { 'User-Agent': OSM_USER_AGENT, Accept: 'application/json' },
      signal: AbortSignal.timeout(10000)
    });

    if (osrmRes.ok) {
      const json = await osrmRes.json();
      if (json?.code === 'Ok' && Array.isArray(json.waypoints) && json.waypoints.length === points.length) {
        const order = json.waypoints
          .map((wp: any, originalIndex: number) => ({
            originalIndex,
            tripIndex: Number(wp?.waypoint_index ?? originalIndex)
          }))
          .sort((a: any, b: any) => a.tripIndex - b.tripIndex)
          .map((x: any) => x.originalIndex);
        return res.json({ success: true, order, isFallback: false });
      }
    }
  } catch {
    // fallback below
  }

  // Fallback: Nearest-neighbor heuristic keeping index 0 (departure) fixed
  const visited = new Set<number>([0]);
  const order = [0];
  let current = 0;
  while (order.length < points.length) {
    let bestIdx = -1;
    let bestDist = Infinity;
    for (let i = 1; i < points.length; i++) {
      if (visited.has(i)) continue;
      const d = haversineMeters(points[current].lat, points[current].lng, points[i].lat, points[i].lng);
      if (d < bestDist) {
        bestDist = d;
        bestIdx = i;
      }
    }
    if (bestIdx === -1) break;
    visited.add(bestIdx);
    order.push(bestIdx);
    current = bestIdx;
  }
  return res.json({ success: true, order, isFallback: true });
});

// Same-origin map tile proxy with cache + automatic fallback (OSM -> Carto -> Esri)
interface TileCacheEntry {
  buffer: Buffer;
  contentType: string;
  ts: number;
}

const routeTileCache = new Map<string, TileCacheEntry>();
const TILE_CACHE_TTL_MS = 1000 * 60 * 60 * 12; // 12h
const TILE_CACHE_MAX_ENTRIES = 500;

function getTileUpstreamUrls(style: string, z: number, x: number, y: number): string[] {
  const osmUrl = `https://tile.openstreetmap.org/${z}/${x}/${y}.png`;
  const esriStreetUrl = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Street_Map/MapServer/tile/${z}/${y}/${x}`;
  const esriSatUrl = `https://server.arcgisonline.com/ArcGIS/rest/services/World_Imagery/MapServer/tile/${z}/${y}/${x}`;

  if (style === 'voyager') return [esriStreetUrl, osmUrl];
  if (style === 'satellite') return [esriSatUrl, esriStreetUrl];
  return [osmUrl, esriStreetUrl];
}

app.get('/api/routes/tiles/:style/:z/:x/:y', async (req: Request, res: Response) => {
  const style = String(req.params.style || 'osm').toLowerCase();
  const z = Number.parseInt(String(req.params.z || ''), 10);
  const x = Number.parseInt(String(req.params.x || ''), 10);
  const yRaw = String(req.params.y || '').replace(/\.png$/i, '');
  const y = Number.parseInt(yRaw, 10);

  if (
    !['osm', 'voyager', 'satellite'].includes(style) ||
    !Number.isInteger(z) || z < 0 || z > 19 ||
    !Number.isInteger(x) || !Number.isInteger(y)
  ) {
    return res.status(400).send('Invalid tile coordinates');
  }

  const maxIndex = 2 ** z;
  if (x < 0 || x >= maxIndex || y < 0 || y >= maxIndex) {
    return res.status(400).send('Tile index out of range');
  }

  const cacheKey = `${style}/${z}/${x}/${y}`;
  const cached = routeTileCache.get(cacheKey);
  if (cached && Date.now() - cached.ts < TILE_CACHE_TTL_MS) {
    res.setHeader('Content-Type', cached.contentType);
    res.setHeader('Cache-Control', 'public, max-age=86400');
    return res.send(cached.buffer);
  }

  const candidates = getTileUpstreamUrls(style, z, x, y);
  for (const upstream of candidates) {
    try {
      const tileRes = await fetch(upstream, {
        headers: {
          'User-Agent': OSM_USER_AGENT,
          Accept: 'image/png,image/jpeg,image/webp,*/*'
        },
        signal: AbortSignal.timeout(7000)
      });
      if (!tileRes.ok) continue;
      const contentType = tileRes.headers.get('content-type') || '';
      if (!contentType.startsWith('image/')) continue;

      const arrBuf = await tileRes.arrayBuffer();
      const buffer = Buffer.from(arrBuf);
      if (buffer.length < 100) continue;

      if (routeTileCache.size >= TILE_CACHE_MAX_ENTRIES) {
        const oldestKey = routeTileCache.keys().next().value;
        if (oldestKey) routeTileCache.delete(oldestKey);
      }
      routeTileCache.set(cacheKey, { buffer, contentType, ts: Date.now() });

      res.setHeader('Content-Type', contentType);
      res.setHeader('Cache-Control', 'public, max-age=86400');
      return res.send(buffer);
    } catch {
      // try next upstream provider
    }
  }

  return res.status(502).send('Tile unavailable');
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
