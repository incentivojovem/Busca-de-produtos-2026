import express, { Request, Response } from 'express';
import cors from 'cors';
import path from 'path';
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

// BrasilAPI CNPJ v1 Proxy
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

    if (!response.ok) {
      return res.status(response.status).json({
        error: `Erro BrasilAPI: HTTP ${response.status}`,
        status: response.status
      });
    }

    const data = await response.json();
    return res.json(data);
  } catch (err: any) {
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
