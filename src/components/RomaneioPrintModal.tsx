import React, { useEffect, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import QRCode from 'react-qr-code';
import { Printer, X, Truck, User, MapPin, Calendar, Loader2 } from 'lucide-react';
import { DeliveryRoute } from '../types';
import {
  buildGoogleMapsDirectionsUrl,
  formatDistanceKm,
  formatDurationPt
} from '../utils/deliveryRouteService';

const ROMANEIO_PRINT_IFRAME_ID = 'romaneio-print-iframe';

function escapeHtml(value: unknown): string {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

interface RomaneioPrintModalProps {
  show: boolean;
  route: DeliveryRoute;
  distanceMeters?: number | null;
  durationSeconds?: number | null;
  onUpdateField: (field: 'driverName' | 'vehiclePlate' | 'vehicleHelper' | 'notes', value: string) => void;
  onSaveAndClose?: () => void;
  onClose: () => void;
}

export const RomaneioPrintModal: React.FC<RomaneioPrintModalProps> = ({
  show,
  route,
  distanceMeters,
  durationSeconds,
  onUpdateField,
  onSaveAndClose,
  onClose
}) => {
  const qrContainerRef = useRef<HTMLDivElement | null>(null);
  const printTimerRef = useRef<number | null>(null);
  const [isPrinting, setIsPrinting] = useState(false);

  useEffect(() => {
    return () => {
      if (printTimerRef.current !== null) {
        window.clearTimeout(printTimerRef.current);
      }
    };
  }, []);

  if (!show || typeof document === 'undefined') return null;

  const now = new Date();
  const issueDate = now.toLocaleDateString('pt-BR');
  const issueTime = now.toLocaleTimeString('pt-BR', { hour: '2-digit', minute: '2-digit' });
  const mapsUrl = buildGoogleMapsDirectionsUrl(route.departure, route.stops);
  const effectiveDist = distanceMeters ?? route.totalDistanceMeters;
  const effectiveDur = durationSeconds ?? route.totalDurationSeconds;
  const hasLocatedStops = route.stops.some(s => typeof s.lat === 'number' && typeof s.lng === 'number');

  const buildPrintableHtml = (): string => {
    let qrSvgHtml = '';
    if (hasLocatedStops && qrContainerRef.current) {
      const svgEl = qrContainerRef.current.querySelector('svg');
      if (svgEl) {
        try {
          qrSvgHtml = new XMLSerializer().serializeToString(svgEl);
        } catch {
          qrSvgHtml = svgEl.outerHTML;
        }
      }
    }

    const summaryMeta = [
      `${route.stops.length} parada(s)`,
      effectiveDist ? formatDistanceKm(effectiveDist) : '',
      effectiveDur ? `~${formatDurationPt(effectiveDur)}` : ''
    ]
      .filter(Boolean)
      .join(' · ');

    const rowsHtml =
      route.stops.length === 0
        ? `<tr><td colspan="6" style="padding:16px;border:1px solid #000;text-align:center;color:#555;">Nenhum cliente adicionado nesta rota.</td></tr>`
        : route.stops
            .map((stop, idx) => {
              const cityState = [stop.cidade, stop.uf].filter(Boolean).join('/');
              const bairroCity = [stop.bairro, cityState].filter(Boolean).join(' · ');
              const priorityBadge =
                stop.priority === 'alta'
                  ? `<div style="font-size:7px;font-weight:900;text-transform:uppercase;background:#000;color:#fff;padding:1px 3px;border-radius:2px;margin-top:2px;display:inline-block;">ALTA</div>`
                  : '';
              const lowBadge =
                stop.priority === 'baixa'
                  ? `<div style="font-size:7.5px;font-weight:700;color:#555;margin-top:2px;text-transform:uppercase;">Baixa</div>`
                  : '';
              const timeBadge = stop.scheduledTime
                ? `<div style="font-size:9px;font-weight:900;margin-top:3px;border:1px solid #000;padding:1px 4px;display:inline-block;">${escapeHtml(stop.scheduledTime)}</div>`
                : '';
              const fantasiaHtml =
                stop.fantasia && stop.fantasia !== stop.name
                  ? `<div style="font-size:9px;color:#333;">${escapeHtml(stop.fantasia)}</div>`
                  : '';
              const cnpjHtml = stop.cnpj
                ? `<div style="font-size:9px;font-family:monospace;margin-top:2px;">CNPJ: ${escapeHtml(stop.cnpj)}</div>`
                : '';
              const phoneHtml = stop.phone
                ? `<div style="font-weight:700;">${escapeHtml(stop.phone)}</div>`
                : '';
              const obsHtml = stop.obs
                ? `<div style="font-size:9px;font-style:italic;margin-top:2px;">${escapeHtml(stop.obs)}</div>`
                : '';

              return `
                <tr>
                  <td style="padding:5px 4px;border:1px solid #000;text-align:center;font-weight:900;font-size:11px;vertical-align:top;">
                    <div>${idx + 1}</div>
                    ${priorityBadge}
                  </td>
                  <td style="padding:5px;border:1px solid #000;font-family:monospace;font-weight:700;vertical-align:top;line-height:1.2;">
                    <div>${escapeHtml(stop.code || '—')}</div>
                    ${timeBadge}
                    ${lowBadge}
                  </td>
                  <td style="padding:5px;border:1px solid #000;vertical-align:top;line-height:1.25;">
                    <div style="font-weight:900;text-transform:uppercase;">${escapeHtml(stop.name)}</div>
                    ${fantasiaHtml}
                    ${cnpjHtml}
                  </td>
                  <td style="padding:5px;border:1px solid #000;vertical-align:top;line-height:1.25;">
                    <div style="font-weight:700;">${escapeHtml(stop.address || 'Endereço não informado')}</div>
                    ${bairroCity ? `<div style="font-size:9px;color:#222;margin-top:2px;">${escapeHtml(bairroCity)}</div>` : ''}
                    <div style="font-size:9px;font-family:monospace;font-weight:700;margin-top:2px;">CEP: ${escapeHtml(stop.cep || 'Não informado')}</div>
                  </td>
                  <td style="padding:5px;border:1px solid #000;vertical-align:top;line-height:1.25;">
                    ${phoneHtml}${obsHtml}${!stop.phone && !stop.obs ? '—' : ''}
                  </td>
                  <td style="padding:5px;border:1px solid #000;vertical-align:bottom;">
                    <div style="height:32px;border-bottom:1px dashed #666;display:flex;align-items:flex-end;justify-content:space-between;font-size:8px;color:#555;padding-bottom:2px;">
                      <span>Recebido</span>
                      <span>___:___</span>
                    </div>
                  </td>
                </tr>`;
            })
            .join('');

    const departureLine = [
      `<strong>${escapeHtml(route.departure?.label || 'Depósito')}</strong>`,
      route.departure?.address ? ` — ${escapeHtml(route.departure.address)}` : '',
      route.departure?.cep ? ` (CEP: ${escapeHtml(route.departure.cep)})` : ''
    ].join('');

    const notesLine = route.notes
      ? `<div style="margin-top:2px;font-size:10px;"><strong>OBS. GERAIS:</strong> ${escapeHtml(route.notes)}</div>`
      : '';

    const qrBlock =
      hasLocatedStops && qrSvgHtml
        ? `<div style="display:flex;flex-direction:column;align-items:center;flex-shrink:0;padding-left:10px;border-left:1px solid #bbb;">
             <div style="padding:4px;background:#fff;border:1px solid #000;width:74px;height:74px;display:flex;align-items:center;justify-content:center;">
               ${qrSvgHtml}
             </div>
             <div style="font-size:7.5px;font-weight:900;text-transform:uppercase;text-align:center;line-height:1.2;margin-top:4px;">
               Rota no Celular<br/>(Google Maps)
             </div>
           </div>`
        : '';

    return `<!doctype html>
<html lang="pt-BR">
<head>
  <meta charset="utf-8" />
  <title>Romaneio de Entrega - ${escapeHtml(route.name || 'Rota')}</title>
  <style>
    @page { size: A4 portrait; margin: 10mm; }
    * { box-sizing: border-box; -webkit-print-color-adjust: exact !important; print-color-adjust: exact !important; }
    html, body { margin: 0; padding: 0; background: #fff; color: #000; font-family: Arial, Helvetica, sans-serif; }
    .sheet { width: 100%; border: 1.5px solid #000; padding: 14px; background: #fff; }
    .top { display: flex; justify-content: space-between; align-items: flex-start; gap: 12px; border-bottom: 2px solid #000; padding-bottom: 10px; }
    .brand { display: flex; align-items: center; gap: 10px; }
    .logo { width: 38px; height: 38px; background: #000; color: #fff; font-weight: 900; font-size: 16px; display: flex; align-items: center; justify-content: center; border-radius: 4px; flex-shrink: 0; }
    .title { font-size: 17px; font-weight: 900; text-transform: uppercase; line-height: 1.1; }
    .subtitle { font-size: 11px; font-weight: 700; color: #333; margin-top: 2px; }
    .meta { text-align: right; font-size: 10.5px; line-height: 1.35; }
    .meta-date { font-weight: 900; text-transform: uppercase; }
    .meta-sub { font-weight: 700; color: #333; }
    .info-grid { display: table; width: 100%; table-layout: fixed; border-bottom: 2px solid #000; border-collapse: collapse; font-size: 10.5px; }
    .info-cell { display: table-cell; padding: 7px 8px; vertical-align: top; }
    .info-cell + .info-cell { border-left: 1px solid #000; }
    .info-label { font-size: 8.5px; font-weight: 900; text-transform: uppercase; color: #444; letter-spacing: 0.04em; }
    .info-value { font-weight: 900; font-size: 12.5px; text-transform: uppercase; margin-top: 2px; min-height: 16px; }
    .info-value.mono { font-family: monospace; }
    .info-value.sm { font-size: 11px; font-weight: 700; }
    .departure { padding: 7px 8px; border-bottom: 2px solid #000; background: #f7f7f7; font-size: 10.5px; line-height: 1.35; }
    table.stops { width: 100%; border-collapse: collapse; font-size: 9.5px; margin-top: 10px; }
    table.stops thead { display: table-header-group; }
    table.stops th { background: #e5e5e5; border: 1px solid #000; padding: 5px; text-align: left; text-transform: uppercase; font-weight: 900; font-size: 9px; }
    table.stops tr { break-inside: avoid; page-break-inside: avoid; }
    .footer { margin-top: 16px; padding-top: 10px; border-top: 2px solid #000; display: flex; align-items: flex-end; justify-content: space-between; gap: 14px; break-inside: avoid; page-break-inside: avoid; }
    .sigs { flex: 1; display: table; width: 100%; table-layout: fixed; }
    .sig-cell { display: table-cell; padding: 0 12px; font-size: 9.5px; }
    .sig-line { height: 34px; border-bottom: 1px solid #000; }
    .sig-label { margin-top: 4px; font-weight: 900; text-transform: uppercase; text-align: center; }
    svg { width: 64px; height: 64px; display: block; }
  </style>
</head>
<body>
  <div class="sheet">
    <div class="top">
      <div class="brand">
        <div class="logo">SF</div>
        <div>
          <div class="title">Romaneio de Entrega</div>
          <div class="subtitle">Rota: ${escapeHtml(route.name || 'Rota sem título')}</div>
        </div>
      </div>
      <div class="meta">
        <div class="meta-date">${escapeHtml(issueDate)} — ${escapeHtml(issueTime)}</div>
        <div class="meta-sub">${escapeHtml(summaryMeta)}</div>
      </div>
    </div>

    <div class="info-grid">
      <div class="info-cell" style="width:42%;">
        <div class="info-label">Motorista</div>
        <div class="info-value">${escapeHtml(route.driverName || '___________________________')}</div>
      </div>
      <div class="info-cell" style="width:24%;">
        <div class="info-label">Placa do Veículo</div>
        <div class="info-value mono">${escapeHtml(route.vehiclePlate || '____________')}</div>
      </div>
      <div class="info-cell" style="width:34%;">
        <div class="info-label">Ajudante / Veículo</div>
        <div class="info-value sm">${escapeHtml(route.vehicleHelper || '—')}</div>
      </div>
    </div>

    <div class="departure">
      <strong>SAÍDA / PONTO DE PARTIDA:</strong> ${departureLine}
      ${notesLine}
    </div>

    <table class="stops">
      <thead>
        <tr>
          <th style="width:6%;text-align:center;">#</th>
          <th style="width:12%;">Cód. / Hora</th>
          <th style="width:26%;">Cliente / CNPJ</th>
          <th style="width:27%;">Endereço / Bairro / CEP</th>
          <th style="width:14%;">Fone / Obs.</th>
          <th style="width:15%;">Assinatura / Hora</th>
        </tr>
      </thead>
      <tbody>
        ${rowsHtml}
      </tbody>
    </table>

    <div class="footer">
      <div class="sigs">
        <div class="sig-cell">
          <div class="sig-line"></div>
          <div class="sig-label">Assinatura do Motorista</div>
        </div>
        <div class="sig-cell">
          <div class="sig-line"></div>
          <div class="sig-label">Conferente / Expedição</div>
        </div>
      </div>
      ${qrBlock}
    </div>
  </div>
</body>
</html>`;
  };

  const handlePrint = () => {
    if (isPrinting) return;
    setIsPrinting(true);

    const release = () => {
      setIsPrinting(false);
    };

    try {
      const html = buildPrintableHtml();
      const existing = document.getElementById(ROMANEIO_PRINT_IFRAME_ID);
      if (existing) existing.remove();

      const printFrame = document.createElement('iframe');
      printFrame.id = ROMANEIO_PRINT_IFRAME_ID;
      printFrame.title = 'Impressão do Romaneio de Entrega';
      printFrame.style.position = 'fixed';
      printFrame.style.right = '0';
      printFrame.style.bottom = '0';
      printFrame.style.width = '0';
      printFrame.style.height = '0';
      printFrame.style.border = '0';
      printFrame.style.opacity = '0';
      printFrame.style.pointerEvents = 'none';
      printFrame.style.zIndex = '-9999';
      document.body.appendChild(printFrame);

      const frameWin = printFrame.contentWindow;
      const frameDoc = frameWin?.document || printFrame.contentDocument;

      if (!frameWin || !frameDoc) {
        printFrame.remove();
        window.print();
        release();
        return;
      }

      frameDoc.open();
      frameDoc.write(html);
      frameDoc.close();

      printTimerRef.current = window.setTimeout(() => {
        try {
          let cleaned = false;
          const cleanup = () => {
            if (cleaned) return;
            cleaned = true;
            window.setTimeout(() => {
              try {
                printFrame.remove();
              } catch {
                // ignore
              }
            }, 400);
          };

          frameWin.addEventListener('afterprint', cleanup);
          window.setTimeout(cleanup, 30000);
          frameWin.focus();
          frameWin.print();
        } catch {
          try {
            printFrame.remove();
          } catch {
            // ignore
          }
          window.print();
        } finally {
          release();
        }
      }, 220);
    } catch {
      window.print();
      release();
    }
  };

  return createPortal(
    <div
      id="romaneio-print-portal"
      className="fixed inset-0 z-[9990] bg-slate-900/60 backdrop-blur-xs flex items-center justify-center p-2 sm:p-4"
    >
      <style>{`
        @media print {
          @page { size: A4 portrait; margin: 10mm; }
          body > *:not(#romaneio-print-portal) {
            display: none !important;
          }
          #romaneio-print-portal {
            position: static !important;
            display: block !important;
            background: #fff !important;
            padding: 0 !important;
            inset: auto !important;
            backdrop-filter: none !important;
          }
          #romaneio-printable-doc {
            max-width: none !important;
            width: 100% !important;
            border: 1.5px solid #000 !important;
            box-shadow: none !important;
            margin: 0 !important;
          }
          #romaneio-printable-doc, #romaneio-printable-doc * {
            -webkit-print-color-adjust: exact !important;
            print-color-adjust: exact !important;
          }
        }
      `}</style>
      <div className="w-full max-w-5xl max-h-[95vh] flex flex-col bg-white dark:bg-slate-900 rounded-2xl border border-slate-200 dark:border-slate-700 shadow-2xl overflow-hidden print:max-w-none print:max-h-none print:rounded-none print:border-0 print:shadow-none print:bg-white print:overflow-visible">
        {/* Modal Header (Hidden on Print) */}
        <div className="px-4 py-3 border-b border-slate-200 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2 shrink-0 print:hidden">
          <div className="flex items-center gap-2 min-w-0">
            <Printer className="w-4 h-4 text-blue-600 shrink-0" />
            <h2 className="text-sm font-black text-slate-900 dark:text-slate-100 truncate">
              Romaneio de Entrega — Pré-visualização de Impressão
            </h2>
          </div>
          <div className="flex items-center gap-2 shrink-0">
            {onSaveAndClose && (
              <button
                type="button"
                onClick={onSaveAndClose}
                className="h-8 px-3 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-700 text-xs font-bold cursor-pointer"
              >
                Salvar dados
              </button>
            )}
            <button
              type="button"
              onClick={handlePrint}
              disabled={isPrinting}
              className="h-8 px-3.5 rounded-lg bg-blue-600 hover:bg-blue-700 disabled:opacity-65 disabled:cursor-wait text-white text-xs font-black inline-flex items-center gap-1.5 cursor-pointer"
            >
              {isPrinting ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Printer className="w-3.5 h-3.5" />
              )}
              {isPrinting ? 'Preparando...' : 'Imprimir Romaneio'}
            </button>
            <button
              type="button"
              onClick={onClose}
              aria-label="Fechar romaneio"
              className="h-8 w-8 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-700 inline-flex items-center justify-center cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Editable Transport Details (Hidden on Print) */}
        <div className="px-4 py-3 bg-slate-50 dark:bg-slate-800/70 border-b border-slate-200 dark:border-slate-800 grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-2.5 shrink-0 print:hidden">
          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1">
              <User className="w-3 h-3" /> Nome do Motorista
            </span>
            <input
              type="text"
              value={route.driverName}
              onChange={e => onUpdateField('driverName', e.target.value)}
              placeholder="Ex.: João Carlos"
              className="h-9 px-2.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400 flex items-center gap-1">
              <Truck className="w-3 h-3" /> Placa do Veículo
            </span>
            <input
              type="text"
              maxLength={10}
              value={route.vehiclePlate}
              onChange={e => onUpdateField('vehiclePlate', e.target.value.toUpperCase())}
              placeholder="Ex.: ABC-1D23"
              className="h-9 px-2.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs font-mono font-bold uppercase text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Ajudante / Veículo (opcional)
            </span>
            <input
              type="text"
              value={route.vehicleHelper || ''}
              onChange={e => onUpdateField('vehicleHelper', e.target.value)}
              placeholder="Ex.: Sprinter / Marcos"
              className="h-9 px-2.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500"
            />
          </label>
          <label className="flex flex-col gap-1">
            <span className="text-[10px] font-black uppercase tracking-wider text-slate-500 dark:text-slate-400">
              Observações da Rota
            </span>
            <input
              type="text"
              value={route.notes || ''}
              onChange={e => onUpdateField('notes', e.target.value)}
              placeholder="Ex.: Priorizar entregas até 12h"
              className="h-9 px-2.5 rounded-lg border border-slate-300 dark:border-slate-600 bg-white dark:bg-slate-900 text-xs font-semibold text-slate-900 dark:text-slate-100 outline-none focus:border-blue-500"
            />
          </label>
        </div>

        {/* Scrollable A4 Printable Area */}
        <div className="flex-1 overflow-y-auto p-3 sm:p-6 bg-slate-100 dark:bg-slate-950 print:p-0 print:bg-white print:overflow-visible">
          <div
            id="romaneio-printable-doc"
            className="mx-auto max-w-[210mm] bg-white text-black border-2 border-black p-4 sm:p-6 shadow-sm print:shadow-none print:max-w-none print:w-full print:border-[1.5px]"
          >
            {/* Document Top Band */}
            <div className="flex items-start justify-between gap-4 border-b-2 border-black pb-3">
              <div className="flex items-center gap-3">
                <div className="w-11 h-11 bg-black text-white flex items-center justify-center font-black text-lg rounded">
                  SF
                </div>
                <div>
                  <div className="text-lg font-black uppercase tracking-tight leading-tight">
                    Romaneio de Entrega
                  </div>
                  <div className="text-[11px] font-bold text-neutral-700">
                    Rota: {route.name || 'Rota sem título'}
                  </div>
                </div>
              </div>
              <div className="text-right text-[11px] leading-snug">
                <div className="font-black uppercase flex items-center justify-end gap-1">
                  <Calendar className="w-3 h-3" /> {issueDate} — {issueTime}
                </div>
                <div className="font-bold text-neutral-700">
                  {route.stops.length} parada(s)
                  {effectiveDist ? ` · ${formatDistanceKm(effectiveDist)}` : ''}
                  {effectiveDur ? ` · ~${formatDurationPt(effectiveDur)}` : ''}
                </div>
              </div>
            </div>

            {/* Transport & Departure Grid */}
            <div className="grid grid-cols-12 border-b-2 border-black text-[11px]">
              <div className="col-span-5 p-2 border-r border-black">
                <div className="text-[9px] font-black uppercase tracking-wider text-neutral-600">
                  Motorista
                </div>
                <div className="font-black text-sm uppercase mt-0.5 min-h-[20px]">
                  {route.driverName || '___________________________'}
                </div>
              </div>
              <div className="col-span-3 p-2 border-r border-black">
                <div className="text-[9px] font-black uppercase tracking-wider text-neutral-600">
                  Placa do Veículo
                </div>
                <div className="font-black font-mono text-sm uppercase mt-0.5 min-h-[20px]">
                  {route.vehiclePlate || '____________'}
                </div>
              </div>
              <div className="col-span-4 p-2">
                <div className="text-[9px] font-black uppercase tracking-wider text-neutral-600">
                  Ajudante / Veículo
                </div>
                <div className="font-bold text-xs uppercase mt-0.5 min-h-[20px]">
                  {route.vehicleHelper || '—'}
                </div>
              </div>
            </div>

            <div className="p-2 border-b-2 border-black text-[11px] flex items-start gap-2 bg-neutral-50">
              <MapPin className="w-3.5 h-3.5 mt-0.5 shrink-0" />
              <div>
                <span className="font-black uppercase">Saída / Ponto de Partida:</span>{' '}
                <span className="font-bold">{route.departure?.label || 'Depósito'}</span>
                {route.departure?.address ? ` — ${route.departure.address}` : ''}
                {route.departure?.cep ? ` (CEP: ${route.departure.cep})` : ''}
                {route.notes && (
                  <div className="mt-0.5 text-[10.5px]">
                    <span className="font-black uppercase">Obs. gerais:</span> {route.notes}
                  </div>
                )}
              </div>
            </div>

            {/* Ordered Stops Table */}
            <table className="w-full border-collapse text-[10px] mt-3">
              <thead>
                <tr className="bg-neutral-200 border border-black text-left uppercase font-black">
                  <th className="p-1.5 border border-black w-8 text-center">#</th>
                  <th className="p-1.5 border border-black w-16">Cód. / Hora</th>
                  <th className="p-1.5 border border-black w-[27%]">Cliente / CNPJ</th>
                  <th className="p-1.5 border border-black w-[29%]">Endereço / Bairro / CEP</th>
                  <th className="p-1.5 border border-black w-[16%]">Fone / Obs.</th>
                  <th className="p-1.5 border border-black w-[18%]">Assinatura / Hora</th>
                </tr>
              </thead>
              <tbody>
                {route.stops.length === 0 ? (
                  <tr>
                    <td colSpan={6} className="p-4 border border-black text-center text-neutral-500">
                      Nenhum cliente adicionado nesta rota.
                    </td>
                  </tr>
                ) : (
                  route.stops.map((stop, idx) => (
                    <tr key={stop.id} className="break-inside-avoid">
                      <td className="p-1.5 border border-black text-center font-black text-xs align-top">
                        <div>{idx + 1}</div>
                        {stop.priority === 'alta' && (
                          <div className="text-[7px] font-black uppercase bg-black text-white px-0.5 rounded mt-0.5">
                            ALTA
                          </div>
                        )}
                      </td>
                      <td className="p-1.5 border border-black font-mono font-bold align-top leading-tight">
                        <div>{stop.code || '—'}</div>
                        {stop.scheduledTime && (
                          <div className="text-[9px] font-sans font-black mt-1 border border-black px-1 py-0.5 inline-block">
                            {stop.scheduledTime}
                          </div>
                        )}
                        {stop.priority === 'baixa' && (
                          <div className="text-[7.5px] font-sans font-bold text-neutral-600 mt-0.5 uppercase">
                            Baixa
                          </div>
                        )}
                      </td>
                      <td className="p-1.5 border border-black align-top">
                        <div className="font-black uppercase leading-tight">{stop.name}</div>
                        {stop.fantasia && stop.fantasia !== stop.name && (
                          <div className="text-[9px] text-neutral-700">{stop.fantasia}</div>
                        )}
                        {stop.cnpj && <div className="text-[9px] font-mono mt-0.5">CNPJ: {stop.cnpj}</div>}
                      </td>
                      <td className="p-1.5 border border-black align-top leading-tight">
                        <div className="font-bold">{stop.address || 'Endereço não informado'}</div>
                        <div className="text-[9px] text-neutral-800 mt-0.5">
                          {[stop.bairro, [stop.cidade, stop.uf].filter(Boolean).join('/')].filter(Boolean).join(' · ')}
                        </div>
                        <div className="text-[9px] font-mono font-bold mt-0.5">
                          CEP: {stop.cep || 'Não informado'}
                        </div>
                      </td>
                      <td className="p-1.5 border border-black align-top leading-tight">
                        {stop.phone && <div className="font-semibold">{stop.phone}</div>}
                        {stop.obs && <div className="text-[9px] italic mt-0.5">{stop.obs}</div>}
                        {!stop.phone && !stop.obs && '—'}
                      </td>
                      <td className="p-1.5 border border-black align-bottom">
                        <div className="h-9 border-b border-dashed border-neutral-500 flex items-end justify-between text-[8px] text-neutral-600 pb-0.5">
                          <span>Recebido</span>
                          <span>___:___</span>
                        </div>
                      </td>
                    </tr>
                  ))
                )}
              </tbody>
            </table>

            {/* Footer with Signatures and QR Code */}
            <div className="mt-5 pt-3 border-t-2 border-black flex items-end justify-between gap-4 break-inside-avoid">
              <div className="flex-1 grid grid-cols-2 gap-6 text-[10px]">
                <div>
                  <div className="h-10 border-b border-black" />
                  <div className="mt-1 font-black uppercase text-center">
                    Assinatura do Motorista
                  </div>
                </div>
                <div>
                  <div className="h-10 border-b border-black" />
                  <div className="mt-1 font-black uppercase text-center">
                    Conferente / Expedição
                  </div>
                </div>
              </div>
              {hasLocatedStops && (
                <div className="flex flex-col items-center shrink-0 pl-2 border-l border-neutral-300">
                  <div ref={qrContainerRef} className="p-1 bg-white border border-black">
                    <QRCode value={mapsUrl} size={64} />
                  </div>
                  <span className="text-[8px] font-black uppercase tracking-wide mt-1 text-center leading-tight">
                    Rota no Celular<br />(Google Maps)
                  </span>
                </div>
              )}
            </div>
          </div>
        </div>
      </div>
    </div>,
    document.body
  );
};
