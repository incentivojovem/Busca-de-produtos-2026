import React, { useState, useRef, useEffect } from 'react';
import {
  ArrowLeft,
  FileSpreadsheet,
  Calendar,
  RotateCcw,
  Sparkles,
  Trash2,
  Printer,
  CheckCircle2
} from 'lucide-react';

export interface IdentificacaoRow {
  pedido: number;
  cliente: string;
  separador: string;
  friosFlv: string;
  retirarLoja: string;
  obs: string;
}

export interface IdentificacaoViewProps {
  onBack: () => void;
  clientesData?: {
    headers: string[];
    rows: Record<string, string>[];
  };
}

const MONTHS_PT_UPPER = [
  'JANEIRO',
  'FEVEREIRO',
  'MARÇO',
  'ABRIL',
  'MAIO',
  'JUNHO',
  'JULHO',
  'AGOSTO',
  'SETEMBRO',
  'OUTUBRO',
  'NOVEMBRO',
  'DEZEMBRO'
];

const createEmptyRows = (): IdentificacaoRow[] =>
  Array.from({ length: 35 }, (_, idx) => ({
    pedido: idx + 1,
    cliente: '',
    separador: '',
    friosFlv: '',
    retirarLoja: '',
    obs: ''
  }));

export const IdentificacaoView: React.FC<IdentificacaoViewProps> = ({
  onBack,
  clientesData
}) => {
  const [dia, setDia] = useState<string>('__');
  const [mes, setMes] = useState<string>('AGOSTO');
  const [ano, setAno] = useState<string>('2026');
  const [orientacao, setOrientacao] = useState<'retrato' | 'paisagem'>('paisagem');
  const [rows, setRows] = useState<IdentificacaoRow[]>(createEmptyRows);
  const [showPrintConfirm, setShowPrintConfirm] = useState(false);

  const printBannerTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    return () => {
      if (printBannerTimerRef.current) {
        clearTimeout(printBannerTimerRef.current);
      }
    };
  }, []);

  const filledCount = rows.filter(
    r =>
      r.cliente.trim() !== '' ||
      r.separador.trim() !== '' ||
      r.friosFlv.trim() !== '' ||
      r.retirarLoja.trim() !== '' ||
      r.obs.trim() !== ''
  ).length;

  const hasClientes = Boolean(clientesData && clientesData.rows && clientesData.rows.length > 0);

  const handleRowChange = (
    index: number,
    field: keyof Omit<IdentificacaoRow, 'pedido'>,
    value: string
  ) => {
    setRows(prev => {
      const next = [...prev];
      next[index] = {
        ...next[index],
        [field]: field === 'obs' ? value : value.toUpperCase()
      };
      return next;
    });
  };

  const handleSetDataAtual = () => {
    const today = new Date();
    setDia(String(today.getDate()).padStart(2, '0'));
    setMes(MONTHS_PT_UPPER[today.getMonth()]);
    setAno(String(today.getFullYear()));
  };

  const handlePadraoImagem = () => {
    setDia('__');
    setMes('AGOSTO');
    setAno('2026');
  };

  const handlePuxarClientes = () => {
    if (!clientesData || !clientesData.rows.length || !clientesData.headers.length) return;
    const firstHeader = clientesData.headers[0];
    setRows(prev =>
      prev.map((row, idx) => {
        const clientRecord = clientesData.rows[idx];
        if (!clientRecord) return row;
        const val = String(clientRecord[firstHeader] ?? '')
          .trim()
          .toUpperCase();
        return {
          ...row,
          cliente: val
        };
      })
    );
  };

  const handleLimpar = () => {
    if (window.confirm('Deseja limpar todas as 35 linhas da ficha de Controle de Pedidos?')) {
      setRows(createEmptyRows());
    }
  };

  // Motor de Impressão de Alta Fidelidade: Canvas 300 DPI (2480 x 1754 px - A4 Paisagem)
  const generateControlePedidosImage = (): string => {
    const width = 2480;
    const height = 1754;
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = height;

    const ctx = canvas.getContext('2d');
    if (!ctx) return '';

    // Fundo branco
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, width, height);

    const paddingX = 40;
    const paddingY = 35;
    const contentWidth = width - paddingX * 2;

    // Cabeçalho
    const headerY = paddingY;
    const headerHeight = 110;
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 6;
    ctx.strokeRect(paddingX, headerY, contentWidth, headerHeight);

    ctx.fillStyle = '#000000';
    ctx.font = '900 46px Arial, Helvetica, sans-serif';
    ctx.textBaseline = 'middle';

    ctx.textAlign = 'left';
    ctx.fillText('CONTROLE DE PEDIDOS', paddingX + 160, headerY + headerHeight / 2);

    ctx.textAlign = 'right';
    const dateText = `${dia || '__'}   ${(mes || 'AGOSTO').toUpperCase()} /${ano || '2026'}`;
    ctx.fillText(dateText, paddingX + contentWidth - 160, headerY + headerHeight / 2);

    // Tabela
    const tableY = headerY + headerHeight + 8;
    const tableHeight = height - paddingY - tableY;
    const theadHeight = 52;

    const ratios = [0.055, 0.32, 0.18, 0.10, 0.155, 0.19];
    const colWidths = ratios.map(r => Math.round(contentWidth * r));
    const sumExceptLast = colWidths.slice(0, -1).reduce((acc, w) => acc + w, 0);
    colWidths[colWidths.length - 1] = contentWidth - sumExceptLast;

    const colStarts: number[] = [];
    let accX = paddingX;
    for (let c = 0; c < colWidths.length; c++) {
      colStarts.push(accX);
      accX += colWidths[c];
    }

    // Cabeçalho da tabela
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(paddingX, tableY, contentWidth, theadHeight);

    const headers = ['PEDIDO', 'CLIENTE:', 'SEPARADOR:', 'FRIOS/FLV', 'RETIRAR EM LOJA:', 'OBS:'];
    const headerAligns: CanvasTextAlign[] = ['center', 'left', 'left', 'center', 'center', 'left'];

    ctx.fillStyle = '#000000';
    ctx.font = '900 24px Arial, Helvetica, sans-serif';
    ctx.textBaseline = 'middle';

    headers.forEach((title, cIdx) => {
      const cx = colStarts[cIdx];
      const cw = colWidths[cIdx];
      const align = headerAligns[cIdx];

      ctx.save();
      ctx.beginPath();
      ctx.rect(cx + 4, tableY, cw - 8, theadHeight);
      ctx.clip();

      ctx.textAlign = align;
      const tx = align === 'center' ? cx + cw / 2 : cx + 12;
      ctx.fillText(title, tx, tableY + theadHeight / 2);
      ctx.restore();
    });

    // Divisórias verticais do cabeçalho
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 4;
    for (let c = 1; c < colStarts.length; c++) {
      ctx.beginPath();
      ctx.moveTo(colStarts[c], tableY);
      ctx.lineTo(colStarts[c], tableY + theadHeight);
      ctx.stroke();
    }

    // Linha inferior do thead
    ctx.lineWidth = 5;
    ctx.beginPath();
    ctx.moveTo(paddingX, tableY + theadHeight);
    ctx.lineTo(paddingX + contentWidth, tableY + theadHeight);
    ctx.stroke();

    // 35 linhas distribuídas igualmente
    const rowHeight = (tableHeight - theadHeight) / 35;

    for (let i = 0; i < 35; i++) {
      const ry = tableY + theadHeight + i * rowHeight;
      const rowData = rows[i];

      // Zebra alternada (#dcdcdc para índice par, #ffffff para índice ímpar)
      ctx.fillStyle = i % 2 === 0 ? '#dcdcdc' : '#ffffff';
      ctx.fillRect(paddingX, ry, contentWidth, rowHeight);

      // Linha horizontal da linha
      if (i > 0) {
        ctx.strokeStyle = '#000000';
        ctx.lineWidth = 2.5;
        ctx.beginPath();
        ctx.moveTo(paddingX, ry);
        ctx.lineTo(paddingX + contentWidth, ry);
        ctx.stroke();
      }

      const centerY = ry + rowHeight / 2;
      ctx.fillStyle = '#000000';
      ctx.textBaseline = 'middle';

      // Col 0: PEDIDO
      ctx.save();
      ctx.beginPath();
      ctx.rect(colStarts[0] + 4, ry, colWidths[0] - 8, rowHeight);
      ctx.clip();
      ctx.font = '900 24px Arial, Helvetica, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText(String(i + 1), colStarts[0] + colWidths[0] / 2, centerY);
      ctx.restore();

      // Col 1: CLIENTE
      if (rowData?.cliente) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(colStarts[1] + 4, ry, colWidths[1] - 8, rowHeight);
        ctx.clip();
        ctx.font = 'bold 21px Arial, Helvetica, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(rowData.cliente.toUpperCase(), colStarts[1] + 12, centerY);
        ctx.restore();
      }

      // Col 2: SEPARADOR
      if (rowData?.separador) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(colStarts[2] + 4, ry, colWidths[2] - 8, rowHeight);
        ctx.clip();
        ctx.font = '20px Arial, Helvetica, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(rowData.separador.toUpperCase(), colStarts[2] + 12, centerY);
        ctx.restore();
      }

      // Col 3: FRIOS/FLV
      if (rowData?.friosFlv) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(colStarts[3] + 4, ry, colWidths[3] - 8, rowHeight);
        ctx.clip();
        ctx.font = 'bold 20px Arial, Helvetica, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(rowData.friosFlv.toUpperCase(), colStarts[3] + colWidths[3] / 2, centerY);
        ctx.restore();
      }

      // Col 4: RETIRAR EM LOJA
      if (rowData?.retirarLoja) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(colStarts[4] + 4, ry, colWidths[4] - 8, rowHeight);
        ctx.clip();
        ctx.font = 'bold 20px Arial, Helvetica, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(rowData.retirarLoja.toUpperCase(), colStarts[4] + colWidths[4] / 2, centerY);
        ctx.restore();
      }

      // Col 5: OBS
      if (rowData?.obs) {
        ctx.save();
        ctx.beginPath();
        ctx.rect(colStarts[5] + 4, ry, colWidths[5] - 8, rowHeight);
        ctx.clip();
        ctx.font = '19px Arial, Helvetica, sans-serif';
        ctx.textAlign = 'left';
        ctx.fillText(rowData.obs, colStarts[5] + 12, centerY);
        ctx.restore();
      }
    }

    // Redesenhar linhas verticais por cima para traços perfeitos
    ctx.strokeStyle = '#000000';
    ctx.lineWidth = 4;
    for (let c = 1; c < colStarts.length; c++) {
      ctx.beginPath();
      ctx.moveTo(colStarts[c], tableY);
      ctx.lineTo(colStarts[c], tableY + tableHeight);
      ctx.stroke();
    }

    // Redesenhar borda externa da tabela por cima
    ctx.lineWidth = 6;
    ctx.strokeRect(paddingX, tableY, contentWidth, tableHeight);

    return canvas.toDataURL('image/png');
  };

  const triggerConfirmBanner = () => {
    if (printBannerTimerRef.current) {
      clearTimeout(printBannerTimerRef.current);
    }
    setShowPrintConfirm(true);
    printBannerTimerRef.current = setTimeout(() => {
      setShowPrintConfirm(false);
    }, 2000);
  };

  const handlePrint = () => {
    triggerConfirmBanner();

    const dataUrl = generateControlePedidosImage();
    if (!dataUrl) {
      window.print();
      return;
    }

    const html = `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>Controle de Pedidos</title>
  <style>
    @page {
      size: landscape;
      margin: 0mm;
    }
    * {
      box-sizing: border-box;
      margin: 0;
      padding: 0;
      -webkit-print-color-adjust: exact !important;
      print-color-adjust: exact !important;
    }
    html, body {
      width: 100%;
      height: 100%;
      background: #ffffff;
      display: flex;
      align-items: center;
      justify-content: center;
      overflow: hidden;
    }
    img {
      width: 29.7cm;
      height: 21.0cm;
      max-width: 100vw;
      max-height: 100vh;
      object-fit: contain;
      display: block;
    }
  </style>
</head>
<body>
  <img src="${dataUrl}" alt="Controle de Pedidos" />
</body>
</html>`;

    try {
      const iframeId = 'controle-pedidos-print-iframe';
      let printFrame = document.getElementById(iframeId) as HTMLIFrameElement | null;

      if (!printFrame) {
        printFrame = document.createElement('iframe');
        printFrame.id = iframeId;
        printFrame.style.position = 'fixed';
        printFrame.style.left = '-9999px';
        printFrame.style.top = '-9999px';
        printFrame.style.width = '0px';
        printFrame.style.height = '0px';
        printFrame.style.border = '0';
        printFrame.style.opacity = '0';
        printFrame.style.pointerEvents = 'none';
        document.body.appendChild(printFrame);
      }

      const frameDoc = printFrame.contentWindow?.document || printFrame.contentDocument;
      if (!frameDoc || !printFrame.contentWindow) {
        window.print();
        return;
      }

      frameDoc.open();
      frameDoc.write(html);
      frameDoc.close();

      setTimeout(() => {
        try {
          if (printFrame?.contentWindow) {
            printFrame.contentWindow.focus();
            printFrame.contentWindow.print();
          } else {
            window.print();
          }
        } catch {
          window.print();
        }
      }, 250);
    } catch {
      window.print();
    }
  };

  const isRetrato = orientacao === 'retrato';

  return (
    <div className="w-full space-y-4">
      {/* Fallback CSS @media print caso window.print() seja acionado diretamente */}
      <style>{`
        @media print {
          @page {
            size: ${isRetrato ? 'portrait' : 'landscape'};
            margin: 4mm;
          }
          body * {
            visibility: hidden !important;
          }
          #ficha-controle-pedidos,
          #ficha-controle-pedidos * {
            visibility: visible !important;
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
          #ficha-controle-pedidos {
            position: fixed !important;
            inset: 0 !important;
            width: 100% !important;
            max-width: none !important;
            margin: 0 !important;
            padding: 0 !important;
            background: #ffffff !important;
            color: #000000 !important;
            box-shadow: none !important;
          }
        }
      `}</style>

      {/* A. Barra Superior de Controles (oculta na impressão) */}
      <div className="print:hidden bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-2xl p-4 sm:p-5 shadow-sm space-y-4">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-4">
          <div className="flex items-start sm:items-center gap-3 flex-wrap">
            <button
              type="button"
              onClick={onBack}
              className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer shrink-0"
            >
              <ArrowLeft className="w-4 h-4" />
              Voltar
            </button>

            <div className="flex items-center gap-3 min-w-0">
              <div className="w-10 h-10 rounded-xl bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-blue-600 dark:text-blue-400 flex items-center justify-center shrink-0">
                <FileSpreadsheet className="w-5 h-5" />
              </div>

              <div className="min-w-0">
                <div className="flex items-center gap-2 flex-wrap">
                  <h2 className="text-lg font-black text-slate-900 dark:text-white tracking-tight leading-tight">
                    Controle de Pedidos
                  </h2>
                  <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 border border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 text-[11px] font-bold">
                    35 Linhas
                  </span>
                  {filledCount > 0 && (
                    <span className="px-2 py-0.5 rounded-md bg-blue-50 dark:bg-blue-950/60 border border-blue-200 dark:border-blue-800 text-blue-700 dark:text-blue-300 text-[11px] font-bold">
                      {filledCount} preenchida(s)
                    </span>
                  )}
                </div>
                <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                  Ficha padrão para preenchimento e impressão em folha completa
                </p>
              </div>
            </div>
          </div>

          {/* Seletor de Orientação + Ações */}
          <div className="flex flex-wrap items-center gap-2">
            {/* Seletor Retrato vs Paisagem */}
            <div className="inline-flex rounded-xl bg-slate-100 dark:bg-slate-800 p-1 border border-slate-200 dark:border-slate-700">
              <button
                type="button"
                onClick={() => setOrientacao('retrato')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                  isRetrato
                    ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Retrato
              </button>
              <button
                type="button"
                onClick={() => setOrientacao('paisagem')}
                className={`px-3 py-1.5 rounded-lg text-xs font-bold transition cursor-pointer ${
                  !isRetrato
                    ? 'bg-white dark:bg-slate-900 text-blue-600 dark:text-blue-400 shadow-sm'
                    : 'text-slate-600 dark:text-slate-300 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                Paisagem
              </button>
            </div>

            <button
              type="button"
              onClick={handleSetDataAtual}
              className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <Calendar className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
              Data Atual
            </button>

            <button
              type="button"
              onClick={handlePadraoImagem}
              className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-slate-50 dark:hover:bg-slate-700 text-slate-700 dark:text-slate-200 text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <RotateCcw className="w-3.5 h-3.5 text-slate-500 dark:text-slate-400" />
              Padrão Imagem
            </button>

            {hasClientes && (
              <button
                type="button"
                onClick={handlePuxarClientes}
                className="h-9 px-3 rounded-xl border border-blue-200 dark:border-blue-800 bg-blue-50 dark:bg-blue-950/40 hover:bg-blue-100 dark:hover:bg-blue-900/60 text-blue-700 dark:text-blue-300 text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer"
              >
                <Sparkles className="w-3.5 h-3.5" />
                Puxar Clientes
              </button>
            )}

            <button
              type="button"
              onClick={handleLimpar}
              className="h-9 px-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 hover:bg-rose-50 dark:hover:bg-rose-950/40 hover:border-rose-200 dark:hover:border-rose-800 text-slate-600 dark:text-slate-300 hover:text-rose-600 dark:hover:text-rose-400 text-xs font-bold inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <Trash2 className="w-3.5 h-3.5" />
              Limpar
            </button>

            <button
              type="button"
              onClick={handlePrint}
              className="h-9 px-4 rounded-xl bg-blue-600 hover:bg-blue-700 text-white text-xs font-black tracking-wide shadow-sm shadow-blue-500/20 inline-flex items-center gap-1.5 transition cursor-pointer"
            >
              <Printer className="w-4 h-4" />
              {isRetrato ? 'Imprimir (Retrato)' : 'Imprimir (Paisagem)'}
            </button>
          </div>
        </div>

        {/* Faixa de confirmação azul exibida por 2 segundos após disparar impressão */}
        {showPrintConfirm && (
          <div className="flex items-center gap-2 px-4 py-2.5 rounded-xl bg-blue-600 text-white text-xs font-bold shadow-sm">
            <CheckCircle2 className="w-4 h-4 shrink-0" />
            <span>Ficha Controle de Pedidos gerada em alta definição e enviada para a impressora.</span>
          </div>
        )}
      </div>

      {/* B. Folha Editável em Tela (#ficha-controle-pedidos) */}
      <div className="w-full overflow-x-auto pb-4 print:overflow-visible print:pb-0">
        <div
          id="ficha-controle-pedidos"
          data-print-document="true"
          style={{ backgroundColor: '#ffffff', color: '#000000' }}
          className={`mx-auto w-full ${
            isRetrato ? 'max-w-[850px]' : 'max-w-[1100px]'
          } bg-[#ffffff] text-[#000000] p-3 sm:p-4 shadow-md border border-slate-300 print:border-0 print:shadow-none print:p-0 [color-scheme:light]`}
        >
          {/* Banner Superior */}
          <div className="border-[2.5px] border-black bg-[#ffffff] text-[#000000] px-4 sm:px-10 py-2 mb-1.5 flex flex-wrap items-center justify-between gap-2">
            <span className="font-black text-base sm:text-xl tracking-wide uppercase text-black select-none">
              CONTROLE DE PEDIDOS
            </span>

            <div className="flex items-center gap-1 font-black text-base sm:text-xl text-black">
              <input
                type="text"
                aria-label="Dia"
                maxLength={4}
                value={dia}
                onChange={e => setDia(e.target.value)}
                className="w-10 bg-transparent text-black text-center font-black uppercase outline-none border-b border-transparent focus:border-blue-600"
              />
              <span className="w-2 inline-block" />
              <input
                type="text"
                aria-label="Mês"
                value={mes}
                onChange={e => setMes(e.target.value.toUpperCase())}
                className="w-28 sm:w-36 bg-transparent text-black text-center font-black uppercase outline-none border-b border-transparent focus:border-blue-600"
              />
              <span className="select-none">/</span>
              <input
                type="text"
                aria-label="Ano"
                maxLength={4}
                value={ano}
                onChange={e => setAno(e.target.value)}
                className="w-14 sm:w-16 bg-transparent text-black text-left font-black outline-none border-b border-transparent focus:border-blue-600"
              />
            </div>
          </div>

          {/* Tabela Principal (35 linhas de 1 a 35) */}
          <table className="w-full table-fixed border-collapse border-[2.5px] border-black bg-[#ffffff] text-[#000000]">
            <colgroup>
              <col style={{ width: isRetrato ? '7%' : '6%' }} />
              <col style={{ width: isRetrato ? '31%' : '32%' }} />
              <col style={{ width: '18%' }} />
              <col style={{ width: '10%' }} />
              <col style={{ width: '15%' }} />
              <col style={{ width: '19%' }} />
            </colgroup>
            <thead>
              <tr className="bg-[#ffffff] text-[#000000] border-b-[2px] border-black">
                <th className="border-r border-black px-1 py-1 text-center font-black text-[10px] sm:text-[11px] leading-tight">
                  PEDIDO
                </th>
                <th className="border-r border-black px-1.5 py-1 text-left font-black text-[10px] sm:text-[11px] leading-tight">
                  CLIENTE:
                </th>
                <th className="border-r border-black px-1.5 py-1 text-left font-black text-[10px] sm:text-[11px] leading-tight">
                  SEPARADOR:
                </th>
                <th className="border-r border-black px-1 py-1 text-center font-black text-[10px] sm:text-[11px] leading-tight">
                  FRIOS/FLV
                </th>
                <th className="border-r border-black px-1 py-1 text-center font-black text-[10px] sm:text-[11px] leading-tight">
                  RETIRAR EM LOJA:
                </th>
                <th className="px-1.5 py-1 text-left font-black text-[10px] sm:text-[11px] leading-tight">
                  OBS:
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((row, idx) => (
                <tr
                  key={row.pedido}
                  style={{ backgroundColor: idx % 2 === 0 ? '#dcdcdc' : '#ffffff' }}
                  className="h-[21px] print:h-[20px] border-b border-black last:border-b-0"
                >
                  <td className="border-r border-black px-1 text-center font-bold text-[11px] text-black select-none leading-none">
                    {row.pedido}
                  </td>
                  <td className="border-r border-black p-0">
                    <input
                      type="text"
                      aria-label={`Cliente linha ${row.pedido}`}
                      value={row.cliente}
                      onChange={e => handleRowChange(idx, 'cliente', e.target.value)}
                      className="w-full h-[21px] print:h-[20px] px-1.5 bg-transparent text-black text-left font-bold uppercase text-[11px] leading-none outline-none focus:bg-blue-50/70"
                    />
                  </td>
                  <td className="border-r border-black p-0">
                    <input
                      type="text"
                      aria-label={`Separador linha ${row.pedido}`}
                      value={row.separador}
                      onChange={e => handleRowChange(idx, 'separador', e.target.value)}
                      className="w-full h-[21px] print:h-[20px] px-1.5 bg-transparent text-black text-left uppercase text-[11px] leading-none outline-none focus:bg-blue-50/70"
                    />
                  </td>
                  <td className="border-r border-black p-0">
                    <input
                      type="text"
                      aria-label={`Frios/FLV linha ${row.pedido}`}
                      value={row.friosFlv}
                      onChange={e => handleRowChange(idx, 'friosFlv', e.target.value)}
                      className="w-full h-[21px] print:h-[20px] px-1 bg-transparent text-black text-center font-bold uppercase text-[11px] leading-none outline-none focus:bg-blue-50/70"
                    />
                  </td>
                  <td className="border-r border-black p-0">
                    <input
                      type="text"
                      aria-label={`Retirar em loja linha ${row.pedido}`}
                      value={row.retirarLoja}
                      onChange={e => handleRowChange(idx, 'retirarLoja', e.target.value)}
                      className="w-full h-[21px] print:h-[20px] px-1 bg-transparent text-black text-center font-bold uppercase text-[11px] leading-none outline-none focus:bg-blue-50/70"
                    />
                  </td>
                  <td className="p-0">
                    <input
                      type="text"
                      aria-label={`Observações linha ${row.pedido}`}
                      value={row.obs}
                      onChange={e => handleRowChange(idx, 'obs', e.target.value)}
                      className="w-full h-[21px] print:h-[20px] px-1.5 bg-transparent text-black text-left text-[11px] leading-none outline-none focus:bg-blue-50/70"
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
