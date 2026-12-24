import React, { useMemo, useState } from 'react';
import {
  BarChart3,
  Calendar,
  ChevronLeft,
  ChevronRight,
  Download,
  List,
  Users,
  TrendingUp,
  TrendingDown,
  Flame,
  ArrowUpDown,
  ExternalLink
} from 'lucide-react';
import { DailyOrderHistoryRecord, OrderSheetStatus } from '../types';
import { normalizeSeparatorName } from '../utils/orderControlService';

export interface SeparatorColorLike {
  text: string;
  dot: string;
  printHex: string;
}

interface ArchivedHistoryMonthlyAnalyticsProps {
  historyList: DailyOrderHistoryRecord[];
  getSeparatorColor: (rawName: string) => SeparatorColorLike | null;
  onClose: () => void;
  onOpenSheet: (historyId: string) => void;
  onFilterMonthInList: (monthSearchToken: string) => void;
  onToast?: (msg: string) => void;
}

type StatusFilter = 'all' | OrderSheetStatus;
type SeparatorSortKey = 'count' | 'avg' | 'priority' | 'name';

interface SeparatorAgg {
  name: string;
  count: number;
  priorityCount: number;
  sheetIds: Set<string>;
  dateKeys: Set<string>;
  byDay: Map<string, number>;
}

interface ClientAgg {
  key: string;
  label: string;
  count: number;
  priorityCount: number;
  dateKeys: Set<string>;
}

interface DayAgg {
  dateKey: string;
  dateLabel: string;
  shortDay: string;
  sheetIds: string[];
  sheetCount: number;
  totalTracked: number;
  separatedCount: number;
  withoutSepCount: number;
  priorityTotal: number;
  filledRows: number;
  topSeparator: string;
  topSeparatorCount: number;
  sepMap: Map<string, number>;
}

interface PeriodStats {
  sheetsCount: number;
  openSheetsCount: number;
  concludedSheetsCount: number;
  distinctDays: number;
  totalTracked: number;
  separatedCount: number;
  withoutSepCount: number;
  priorityTotal: number;
  filledRows: number;
  separatedPctNum: number;
  withoutSepPctNum: number;
  separatedPct: string;
  withoutSepPct: string;
  avgPerSheet: number;
  avgPerDay: number;
  uniqueClientsCount: number;
  peakDay: DayAgg | null;
  bySeparator: Array<{
    name: string;
    count: number;
    priorityCount: number;
    sheetsActive: number;
    daysActive: number;
    avgPerSheet: number;
    pctOfSeparated: number;
    pctOfTotal: number;
    dailyEntries: Array<{ dateKey: string; shortDay: string; count: number }>;
  }>;
  topClients: Array<{
    key: string;
    label: string;
    count: number;
    priorityCount: number;
    daysCount: number;
  }>;
  days: DayAgg[];
}

const MONTH_NAMES_PT = [
  'Janeiro',
  'Fevereiro',
  'Março',
  'Abril',
  'Maio',
  'Junho',
  'Julho',
  'Agosto',
  'Setembro',
  'Outubro',
  'Novembro',
  'Dezembro'
];

const MONTH_SHORT_PT = [
  'Jan',
  'Fev',
  'Mar',
  'Abr',
  'Mai',
  'Jun',
  'Jul',
  'Ago',
  'Set',
  'Out',
  'Nov',
  'Dez'
];

function extractMonthKey(item: DailyOrderHistoryRecord): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(item.dateKey || '')) {
    return item.dateKey.slice(0, 7);
  }
  const isoMatch = String(item.archivedAt || '').match(/^(\d{4}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const labelMatch = String(item.dateLabel || '').match(/(\d{2})\/(\d{2})\/(\d{4})/);
  if (labelMatch) return `${labelMatch[3]}-${labelMatch[2]}`;
  return 'sem-data';
}

function extractDateKey(item: DailyOrderHistoryRecord): string {
  if (/^\d{4}-\d{2}-\d{2}$/.test(item.dateKey || '')) return item.dateKey;
  const isoMatch = String(item.archivedAt || '').match(/^(\d{4}-\d{2}-\d{2})/);
  if (isoMatch) return isoMatch[1];
  const labelMatch = String(item.dateLabel || '').match(/(\d{2})\/(\d{2})\/(\d{4})/);
  if (labelMatch) return `${labelMatch[3]}-${labelMatch[2]}-${labelMatch[1]}`;
  return item.id || 'sem-data';
}

function formatMonthLong(monthKey: string): string {
  const m = monthKey.match(/^(\d{4})-(\d{2})$/);
  if (!m) return monthKey;
  const monthIdx = Number(m[2]) - 1;
  return `${MONTH_NAMES_PT[monthIdx] || m[2]} de ${m[1]}`;
}

function formatMonthShort(monthKey: string): string {
  const m = monthKey.match(/^(\d{4})-(\d{2})$/);
  if (!m) return monthKey;
  const monthIdx = Number(m[2]) - 1;
  return `${MONTH_SHORT_PT[monthIdx] || m[2]}/${m[1].slice(2)}`;
}

function formatMonthSearchToken(monthKey: string): string {
  const m = monthKey.match(/^(\d{4})-(\d{2})$/);
  if (!m) return monthKey;
  return `${m[2]}/${m[1]}`;
}

function formatShortDay(dateKey: string): string {
  const m = dateKey.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return dateKey;
  return `${m[3]}/${m[2]}`;
}

function formatDatePt(dateKey: string): string {
  const m = dateKey.match(/^(\d{4})-(\d{2})-(\d{2})$/);
  if (!m) return dateKey;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

function formatPct(count: number, total: number): string {
  if (total <= 0) return '0%';
  const pct = (count / total) * 100;
  return `${pct % 1 === 0 ? pct.toFixed(0) : pct.toFixed(1).replace('.', ',')}%`;
}

function formatDecimal(num: number): string {
  if (!Number.isFinite(num) || num <= 0) return '0';
  return num % 1 === 0 ? num.toFixed(0) : num.toFixed(1).replace('.', ',');
}

function normalizeClientKey(raw: string): string {
  return raw.replace(/\s+/g, ' ').trim().toUpperCase();
}

function computePeriodStats(items: DailyOrderHistoryRecord[]): PeriodStats {
  const sepMap = new Map<string, SeparatorAgg>();
  const clientMap = new Map<string, ClientAgg>();
  const dayMap = new Map<string, DayAgg>();

  let openSheetsCount = 0;
  let concludedSheetsCount = 0;
  let separatedCount = 0;
  let withoutSepCount = 0;
  let priorityTotal = 0;
  let filledRows = 0;

  for (const item of items) {
    if (item.status === 'aberto') openSheetsCount += 1;
    else concludedSheetsCount += 1;

    const dKey = extractDateKey(item);
    let dayEntry = dayMap.get(dKey);
    if (!dayEntry) {
      dayEntry = {
        dateKey: dKey,
        dateLabel: formatDatePt(dKey),
        shortDay: formatShortDay(dKey),
        sheetIds: [],
        sheetCount: 0,
        totalTracked: 0,
        separatedCount: 0,
        withoutSepCount: 0,
        priorityTotal: 0,
        filledRows: 0,
        topSeparator: '',
        topSeparatorCount: 0,
        sepMap: new Map<string, number>()
      };
      dayMap.set(dKey, dayEntry);
    }
    dayEntry.sheetIds.push(item.id);
    dayEntry.sheetCount += 1;

    for (const row of item.rows) {
      const clienteRaw = String(row.cliente ?? '').trim();
      const hasCliente = clienteRaw !== '';
      const sepName = normalizeSeparatorName(row.separador);
      const obsRaw = String(row.obs ?? '').trim();
      const isPrio = Boolean(row.prioridade);

      if (hasCliente || sepName || obsRaw) {
        filledRows += 1;
        dayEntry.filledRows += 1;
      }

      if (sepName) {
        separatedCount += 1;
        dayEntry.separatedCount += 1;
        dayEntry.totalTracked += 1;
        if (isPrio) {
          priorityTotal += 1;
          dayEntry.priorityTotal += 1;
        }
        dayEntry.sepMap.set(sepName, (dayEntry.sepMap.get(sepName) || 0) + 1);

        let currSep = sepMap.get(sepName);
        if (!currSep) {
          currSep = {
            name: sepName,
            count: 0,
            priorityCount: 0,
            sheetIds: new Set(),
            dateKeys: new Set(),
            byDay: new Map()
          };
          sepMap.set(sepName, currSep);
        }
        currSep.count += 1;
        if (isPrio) currSep.priorityCount += 1;
        currSep.sheetIds.add(item.id);
        currSep.dateKeys.add(dKey);
        currSep.byDay.set(dKey, (currSep.byDay.get(dKey) || 0) + 1);
      } else if (hasCliente) {
        withoutSepCount += 1;
        dayEntry.withoutSepCount += 1;
        dayEntry.totalTracked += 1;
        if (isPrio) {
          priorityTotal += 1;
          dayEntry.priorityTotal += 1;
        }
      }

      if (hasCliente) {
        const cKey = normalizeClientKey(clienteRaw);
        let currClient = clientMap.get(cKey);
        if (!currClient) {
          currClient = {
            key: cKey,
            label: cKey,
            count: 0,
            priorityCount: 0,
            dateKeys: new Set()
          };
          clientMap.set(cKey, currClient);
        }
        currClient.count += 1;
        if (isPrio) currClient.priorityCount += 1;
        currClient.dateKeys.add(dKey);
      }
    }
  }

  const totalTracked = separatedCount + withoutSepCount;
  const days = Array.from(dayMap.values())
    .map(d => {
      let topName = '';
      let topCount = 0;
      for (const [name, cnt] of d.sepMap.entries()) {
        if (cnt > topCount || (cnt === topCount && name.localeCompare(topName, 'pt-BR') < 0)) {
          topName = name;
          topCount = cnt;
        }
      }
      return {
        ...d,
        topSeparator: topName,
        topSeparatorCount: topCount
      };
    })
    .sort((a, b) => a.dateKey.localeCompare(b.dateKey));

  let peakDay: DayAgg | null = null;
  for (const d of days) {
    if (!peakDay || d.totalTracked > peakDay.totalTracked) {
      peakDay = d;
    }
  }

  const bySeparator = Array.from(sepMap.values())
    .map(s => {
      const sheetsActive = s.sheetIds.size;
      const daysActive = s.dateKeys.size;
      const dailyEntries = Array.from(s.byDay.entries())
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([dateKey, count]) => ({
          dateKey,
          shortDay: formatShortDay(dateKey),
          count
        }));
      return {
        name: s.name,
        count: s.count,
        priorityCount: s.priorityCount,
        sheetsActive,
        daysActive,
        avgPerSheet: sheetsActive > 0 ? s.count / sheetsActive : 0,
        pctOfSeparated: separatedCount > 0 ? (s.count / separatedCount) * 100 : 0,
        pctOfTotal: totalTracked > 0 ? (s.count / totalTracked) * 100 : 0,
        dailyEntries
      };
    })
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'pt-BR'));

  const topClients = Array.from(clientMap.values())
    .map(c => ({
      key: c.key,
      label: c.label,
      count: c.count,
      priorityCount: c.priorityCount,
      daysCount: c.dateKeys.size
    }))
    .sort((a, b) => b.count - a.count || b.daysCount - a.daysCount || a.label.localeCompare(b.label, 'pt-BR'))
    .slice(0, 10);

  return {
    sheetsCount: items.length,
    openSheetsCount,
    concludedSheetsCount,
    distinctDays: days.length,
    totalTracked,
    separatedCount,
    withoutSepCount,
    priorityTotal,
    filledRows,
    separatedPctNum: totalTracked > 0 ? (separatedCount / totalTracked) * 100 : 0,
    withoutSepPctNum: totalTracked > 0 ? (withoutSepCount / totalTracked) * 100 : 0,
    separatedPct: formatPct(separatedCount, totalTracked),
    withoutSepPct: formatPct(withoutSepCount, totalTracked),
    avgPerSheet: items.length > 0 ? totalTracked / items.length : 0,
    avgPerDay: days.length > 0 ? totalTracked / days.length : 0,
    uniqueClientsCount: clientMap.size,
    peakDay: peakDay && peakDay.totalTracked > 0 ? peakDay : null,
    bySeparator,
    topClients,
    days
  };
}

function csvCell(val: string | number): string {
  const s = String(val ?? '');
  if (s.includes(';') || s.includes('"') || s.includes('\n')) {
    return `"${s.replace(/"/g, '""')}"`;
  }
  return s;
}

export const ArchivedHistoryMonthlyAnalytics: React.FC<ArchivedHistoryMonthlyAnalyticsProps> = ({
  historyList,
  getSeparatorColor,
  onClose,
  onOpenSheet,
  onFilterMonthInList,
  onToast
}) => {
  const [statusFilter, setStatusFilter] = useState<StatusFilter>('all');
  const [sepSort, setSepSort] = useState<SeparatorSortKey>('count');
  const [expandedSepName, setExpandedSepName] = useState<string | null>(null);
  const [selectedDayKey, setSelectedDayKey] = useState<string | null>(null);

  const statusFilteredList = useMemo(() => {
    if (statusFilter === 'all') return historyList;
    return historyList.filter(item =>
      statusFilter === 'aberto' ? item.status === 'aberto' : item.status !== 'aberto'
    );
  }, [historyList, statusFilter]);

  const monthSummaries = useMemo(() => {
    const groups = new Map<string, DailyOrderHistoryRecord[]>();
    for (const item of statusFilteredList) {
      const mKey = extractMonthKey(item);
      const arr = groups.get(mKey) || [];
      arr.push(item);
      groups.set(mKey, arr);
    }
    return Array.from(groups.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([monthKey, items]) => ({
        monthKey,
        labelLong: formatMonthLong(monthKey),
        labelShort: formatMonthShort(monthKey),
        searchToken: formatMonthSearchToken(monthKey),
        items,
        stats: computePeriodStats(items)
      }));
  }, [statusFilteredList]);

  // Default to the most recent month available (or 'all' when none)
  const [selectedMonthKey, setSelectedMonthKey] = useState<string>(() => {
    if (historyList.length === 0) return 'all';
    const keys = historyList.map(extractMonthKey).sort();
    return keys[keys.length - 1] || 'all';
  });

  // Ensure selectedMonthKey remains valid if status filter removes that month
  const activeMonthKey = useMemo(() => {
    if (selectedMonthKey === 'all') return 'all';
    if (monthSummaries.some(m => m.monthKey === selectedMonthKey)) return selectedMonthKey;
    return monthSummaries.length > 0 ? monthSummaries[monthSummaries.length - 1].monthKey : 'all';
  }, [selectedMonthKey, monthSummaries]);

  const activeMonthIdx = useMemo(
    () => monthSummaries.findIndex(m => m.monthKey === activeMonthKey),
    [monthSummaries, activeMonthKey]
  );

  const activeMonthSummary = activeMonthIdx >= 0 ? monthSummaries[activeMonthIdx] : null;
  const previousMonthSummary = activeMonthIdx > 0 ? monthSummaries[activeMonthIdx - 1] : null;

  const allMonthsStats = useMemo(
    () => computePeriodStats(statusFilteredList),
    [statusFilteredList]
  );

  const currentStats = activeMonthSummary ? activeMonthSummary.stats : allMonthsStats;

  const deltaVsPrevPct = useMemo(() => {
    if (!activeMonthSummary || !previousMonthSummary) return null;
    const prev = previousMonthSummary.stats.totalTracked;
    const curr = activeMonthSummary.stats.totalTracked;
    if (prev <= 0) return null;
    return ((curr - prev) / prev) * 100;
  }, [activeMonthSummary, previousMonthSummary]);

  const sortedSeparators = useMemo(() => {
    const arr = [...currentStats.bySeparator];
    if (sepSort === 'avg') {
      arr.sort((a, b) => b.avgPerSheet - a.avgPerSheet || b.count - a.count || a.name.localeCompare(b.name, 'pt-BR'));
    } else if (sepSort === 'priority') {
      arr.sort((a, b) => b.priorityCount - a.priorityCount || b.count - a.count || a.name.localeCompare(b.name, 'pt-BR'));
    } else if (sepSort === 'name') {
      arr.sort((a, b) => a.name.localeCompare(b.name, 'pt-BR'));
    } else {
      arr.sort((a, b) => b.count - a.count || a.name.localeCompare(b.name, 'pt-BR'));
    }
    return arr;
  }, [currentStats.bySeparator, sepSort]);

  const maxMonthOrders = useMemo(
    () => Math.max(1, ...monthSummaries.map(m => m.stats.totalTracked)),
    [monthSummaries]
  );

  const maxDayOrders = useMemo(
    () => Math.max(1, ...currentStats.days.map(d => d.totalTracked)),
    [currentStats.days]
  );

  const activeDayDetail = useMemo(() => {
    if (!selectedDayKey) return null;
    return currentStats.days.find(d => d.dateKey === selectedDayKey) || null;
  }, [currentStats.days, selectedDayKey]);

  const handleSelectMonth = (key: string) => {
    setSelectedMonthKey(key);
    setSelectedDayKey(null);
    setExpandedSepName(null);
  };

  const handleExportCsv = () => {
    try {
      const periodLabel = activeMonthSummary ? activeMonthSummary.labelLong : 'Todos os meses';
      const lines: string[] = [];

      lines.push(`Relatório de Pedidos Arquivados;${csvCell(periodLabel)}`);
      lines.push(`Planilhas;${currentStats.sheetsCount}`);
      lines.push(`Total de Pedidos;${currentStats.totalTracked}`);
      lines.push(`Separados;${currentStats.separatedCount};${currentStats.separatedPct}`);
      lines.push(`Sem Separador;${currentStats.withoutSepCount};${currentStats.withoutSepPct}`);
      lines.push(`Prioridades;${currentStats.priorityTotal}`);
      lines.push(`Média por Planilha;${formatDecimal(currentStats.avgPerSheet)}`);
      lines.push(`Clientes Únicos;${currentStats.uniqueClientsCount}`);
      lines.push('');

      lines.push('RESUMO POR MÊS');
      lines.push(['Mês', 'Planilhas', 'Concluídas', 'Em aberto', 'Total Pedidos', 'Separados', '% Separados', 'Sem Separador', 'Prioridades', 'Média/Planilha'].map(csvCell).join(';'));
      for (const m of monthSummaries) {
        lines.push(
          [
            m.labelLong,
            m.stats.sheetsCount,
            m.stats.concludedSheetsCount,
            m.stats.openSheetsCount,
            m.stats.totalTracked,
            m.stats.separatedCount,
            m.stats.separatedPct,
            m.stats.withoutSepCount,
            m.stats.priorityTotal,
            formatDecimal(m.stats.avgPerSheet)
          ]
            .map(csvCell)
            .join(';')
        );
      }
      lines.push('');

      lines.push(`DETALHE POR DIA (${periodLabel})`);
      lines.push(['Data', 'Planilhas', 'Total Pedidos', 'Separados', 'Sem Separador', 'Prioridades', 'Destaque'].map(csvCell).join(';'));
      for (const d of currentStats.days) {
        lines.push(
          [
            d.dateLabel,
            d.sheetCount,
            d.totalTracked,
            d.separatedCount,
            d.withoutSepCount,
            d.priorityTotal,
            d.topSeparator ? `${d.topSeparator} (${d.topSeparatorCount})` : ''
          ]
            .map(csvCell)
            .join(';')
        );
      }
      lines.push('');

      lines.push(`RANKING POR SEPARADOR (${periodLabel})`);
      lines.push(['Separador', 'Pedidos', '% Separados', '% Total', 'Planilhas Ativas', 'Dias Ativos', 'Média/Planilha', 'Prioridades'].map(csvCell).join(';'));
      for (const s of sortedSeparators) {
        lines.push(
          [
            s.name,
            s.count,
            formatPct(s.count, currentStats.separatedCount),
            formatPct(s.count, currentStats.totalTracked),
            s.sheetsActive,
            s.daysActive,
            formatDecimal(s.avgPerSheet),
            s.priorityCount
          ]
            .map(csvCell)
            .join(';')
        );
      }

      const bom = '\uFEFF';
      const blob = new Blob([bom + lines.join('\r\n')], { type: 'text/csv;charset=utf-8;' });
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `analise-pedidos-${activeMonthKey === 'all' ? 'todos-meses' : activeMonthKey}.csv`;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      onToast?.('Relatório CSV exportado com sucesso.');
    } catch {
      onToast?.('Não foi possível exportar o CSV.');
    }
  };

  if (historyList.length === 0) {
    return (
      <div className="py-12 text-center border border-dashed border-slate-200 dark:border-slate-800 rounded-xl space-y-2">
        <BarChart3 className="w-7 h-7 mx-auto text-slate-300 dark:text-slate-600" />
        <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
          Nenhuma planilha arquivada para analisar ainda
        </p>
        <p className="text-xs text-slate-500 dark:text-slate-400">
          Assim que houver planilhas salvas no histórico, os indicadores mensais aparecerão aqui.
        </p>
      </div>
    );
  }

  return (
    <div className="space-y-4">
      {/* Top Toolbar: Period title + Status filter + Export + Back to list */}
      <div className="p-3 sm:p-4 rounded-xl border border-blue-200/80 dark:border-blue-900/70 bg-blue-50/40 dark:bg-blue-950/20 space-y-3">
        <div className="flex flex-col lg:flex-row lg:items-center justify-between gap-3">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-8 h-8 rounded-lg bg-blue-600 text-white flex items-center justify-center shrink-0">
              <BarChart3 className="w-4 h-4" />
            </div>
            <div className="min-w-0">
              <h3 className="text-sm font-extrabold text-slate-900 dark:text-white leading-tight truncate">
                Análise Mensal · {activeMonthSummary ? activeMonthSummary.labelLong : 'Todos os meses'}
              </h3>
              <p className="text-[11px] text-slate-600 dark:text-slate-400 mt-0.5 tabular-nums">
                Consolidado de {currentStats.sheetsCount}{' '}
                {currentStats.sheetsCount === 1 ? 'planilha arquivada' : 'planilhas arquivadas'} em{' '}
                {currentStats.distinctDays} {currentStats.distinctDays === 1 ? 'dia' : 'dias'}
              </p>
            </div>
          </div>

          <div className="flex flex-wrap items-center gap-2 shrink-0">
            {/* Status segmented control */}
            <div className="inline-flex rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 p-0.5">
              {(
                [
                  { id: 'all', label: 'Todas' },
                  { id: 'concluido', label: 'Concluídas' },
                  { id: 'aberto', label: 'Em aberto' }
                ] as const
              ).map(opt => {
                const active = statusFilter === opt.id;
                return (
                  <button
                    key={opt.id}
                    type="button"
                    onClick={() => setStatusFilter(opt.id)}
                    className={`h-7 px-2.5 rounded-md text-[11px] font-bold transition cursor-pointer ${
                      active
                        ? 'bg-slate-900 dark:bg-white text-white dark:text-slate-900'
                        : 'text-slate-600 dark:text-slate-300 hover:bg-slate-100 dark:hover:bg-slate-800'
                    }`}
                  >
                    {opt.label}
                  </button>
                );
              })}
            </div>

            {activeMonthSummary && (
              <button
                type="button"
                onClick={() => onFilterMonthInList(activeMonthSummary.searchToken)}
                title={`Ver apenas as planilhas de ${activeMonthSummary.labelLong} na lista`}
                className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-bold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer"
              >
                <List className="w-3.5 h-3.5" />
                <span>Ver planilhas</span>
              </button>
            )}

            <button
              type="button"
              onClick={handleExportCsv}
              className="h-8 px-2.5 rounded-lg border border-emerald-200 dark:border-emerald-800 bg-emerald-50 dark:bg-emerald-950/40 hover:bg-emerald-100 dark:hover:bg-emerald-900/50 text-[11px] font-bold text-emerald-800 dark:text-emerald-300 inline-flex items-center gap-1 cursor-pointer"
            >
              <Download className="w-3.5 h-3.5" />
              <span>Exportar CSV</span>
            </button>

            <button
              type="button"
              onClick={onClose}
              className="h-8 px-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-[11px] font-bold text-slate-700 dark:text-slate-200 inline-flex items-center gap-1 cursor-pointer"
            >
              <span>Fechar análise</span>
            </button>
          </div>
        </div>

        {/* Month Selector Strip */}
        {monthSummaries.length > 0 && (
          <div className="flex items-center gap-2 pt-1">
            {activeMonthKey !== 'all' && monthSummaries.length > 1 && (
              <div className="inline-flex items-center shrink-0">
                <button
                  type="button"
                  disabled={activeMonthIdx <= 0}
                  onClick={() => {
                    if (activeMonthIdx > 0) handleSelectMonth(monthSummaries[activeMonthIdx - 1].monthKey);
                  }}
                  aria-label="Mês anterior"
                  className="h-8 w-7 inline-flex items-center justify-center rounded-l-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                >
                  <ChevronLeft className="w-4 h-4" />
                </button>
                <button
                  type="button"
                  disabled={activeMonthIdx >= monthSummaries.length - 1}
                  onClick={() => {
                    if (activeMonthIdx < monthSummaries.length - 1) {
                      handleSelectMonth(monthSummaries[activeMonthIdx + 1].monthKey);
                    }
                  }}
                  aria-label="Próximo mês"
                  className="h-8 w-7 inline-flex items-center justify-center rounded-r-lg border-y border-r border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-600 dark:text-slate-300 disabled:opacity-40 cursor-pointer disabled:cursor-not-allowed"
                >
                  <ChevronRight className="w-4 h-4" />
                </button>
              </div>
            )}

            <div className="flex items-center gap-1.5 overflow-x-auto pb-0.5 min-w-0">
              <button
                type="button"
                onClick={() => handleSelectMonth('all')}
                className={`h-8 px-3 rounded-lg border text-xs font-bold whitespace-nowrap inline-flex items-center gap-1.5 shrink-0 transition cursor-pointer ${
                  activeMonthKey === 'all'
                    ? 'border-blue-600 bg-blue-600 text-white'
                    : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200'
                }`}
              >
                <span>Todos os meses</span>
                <span
                  className={`text-[10px] font-['JetBrains_Mono',monospace] tabular-nums ${
                    activeMonthKey === 'all' ? 'text-blue-100' : 'text-slate-400 dark:text-slate-500'
                  }`}
                >
                  ({allMonthsStats.sheetsCount})
                </span>
              </button>

              {[...monthSummaries].reverse().map(m => {
                const isSelected = activeMonthKey === m.monthKey;
                return (
                  <button
                    key={m.monthKey}
                    type="button"
                    onClick={() => handleSelectMonth(m.monthKey)}
                    className={`h-8 px-3 rounded-lg border text-xs font-bold whitespace-nowrap inline-flex items-center gap-1.5 shrink-0 transition cursor-pointer ${
                      isSelected
                        ? 'border-blue-600 bg-blue-600 text-white'
                        : 'border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 hover:bg-slate-50 dark:hover:bg-slate-800 text-slate-700 dark:text-slate-200'
                    }`}
                  >
                    <Calendar className="w-3 h-3 opacity-80" />
                    <span>{m.labelShort}</span>
                    <span
                      className={`text-[10px] font-['JetBrains_Mono',monospace] tabular-nums ${
                        isSelected ? 'text-blue-100' : 'text-slate-400 dark:text-slate-500'
                      }`}
                    >
                      {m.stats.totalTracked}
                    </span>
                  </button>
                );
              })}
            </div>
          </div>
        )}
      </div>

      {statusFilteredList.length === 0 ? (
        <div className="py-10 text-center border border-dashed border-slate-200 dark:border-slate-800 rounded-xl space-y-1">
          <p className="text-sm font-semibold text-slate-700 dark:text-slate-200">
            Nenhuma planilha encontrada para este filtro de status
          </p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Altere o filtro acima para &ldquo;Todas&rdquo; para visualizar os dados completos.
          </p>
        </div>
      ) : (
        <>
          {/* KPI Summary Grid */}
          <div className="grid grid-cols-2 lg:grid-cols-4 gap-2.5">
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 p-3 space-y-0.5 min-w-0">
              <span className="text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400 block">
                Planilhas arquivadas
              </span>
              <div className="text-xl sm:text-2xl font-extrabold text-slate-900 dark:text-white font-['JetBrains_Mono',monospace] tabular-nums">
                {currentStats.sheetsCount}
              </div>
              <div className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                {currentStats.concludedSheetsCount} concl.
                {currentStats.openSheetsCount > 0 ? ` · ${currentStats.openSheetsCount} aberta(s)` : ''} ·{' '}
                média {formatDecimal(currentStats.avgPerSheet)}/plan.
              </div>
            </div>

            <div className="rounded-xl border border-blue-200/80 dark:border-blue-900/70 bg-blue-50/50 dark:bg-blue-950/25 p-3 space-y-0.5 min-w-0">
              <span className="text-[10px] font-bold uppercase tracking-wider text-blue-700 dark:text-blue-400 block">
                Total de pedidos
              </span>
              <div className="flex flex-wrap items-baseline gap-x-1.5">
                <span className="text-xl sm:text-2xl font-extrabold text-blue-700 dark:text-blue-400 font-['JetBrains_Mono',monospace] tabular-nums">
                  {currentStats.totalTracked}
                </span>
                {deltaVsPrevPct !== null && (
                  <span
                    title={`Comparado a ${previousMonthSummary?.labelLong}`}
                    className={`text-[10px] font-bold font-['JetBrains_Mono',monospace] tabular-nums inline-flex items-center gap-0.5 ${
                      deltaVsPrevPct >= 0
                        ? 'text-emerald-700 dark:text-emerald-400'
                        : 'text-amber-700 dark:text-amber-400'
                    }`}
                  >
                    {deltaVsPrevPct >= 0 ? (
                      <TrendingUp className="w-3 h-3" />
                    ) : (
                      <TrendingDown className="w-3 h-3" />
                    )}
                    {deltaVsPrevPct >= 0 ? '+' : ''}
                    {formatDecimal(deltaVsPrevPct)}%
                  </span>
                )}
              </div>
              <div className="text-[10px] text-blue-700/80 dark:text-blue-300/80 tabular-nums">
                {currentStats.priorityTotal > 0
                  ? `${currentStats.priorityTotal} prioridade(s) · média ${formatDecimal(currentStats.avgPerDay)}/dia`
                  : `média ${formatDecimal(currentStats.avgPerDay)} pedido(s)/dia`}
              </div>
            </div>

            <div className="rounded-xl border border-emerald-200/80 dark:border-emerald-900/70 bg-emerald-50/50 dark:bg-emerald-950/25 p-3 space-y-0.5 min-w-0">
              <span className="text-[10px] font-bold uppercase tracking-wider text-emerald-700 dark:text-emerald-400 block">
                Separados
              </span>
              <div className="flex flex-wrap items-baseline gap-x-1.5">
                <span className="text-xl sm:text-2xl font-extrabold text-emerald-700 dark:text-emerald-400 font-['JetBrains_Mono',monospace] tabular-nums">
                  {currentStats.separatedPct}
                </span>
                <span className="text-xs font-bold text-emerald-600/80 dark:text-emerald-300/80 font-['JetBrains_Mono',monospace] tabular-nums">
                  ({currentStats.separatedCount})
                </span>
              </div>
              <div className="text-[10px] text-emerald-700/80 dark:text-emerald-300/80 tabular-nums">
                {currentStats.bySeparator.length}{' '}
                {currentStats.bySeparator.length === 1 ? 'separador ativo' : 'separadores ativos'}
              </div>
            </div>

            <div className="rounded-xl border border-amber-200/80 dark:border-amber-900/70 bg-amber-50/50 dark:bg-amber-950/25 p-3 space-y-0.5 min-w-0">
              <span className="text-[10px] font-bold uppercase tracking-wider text-amber-700 dark:text-amber-400 block">
                Sem separador
              </span>
              <div className="flex flex-wrap items-baseline gap-x-1.5">
                <span className="text-xl sm:text-2xl font-extrabold text-amber-700 dark:text-amber-400 font-['JetBrains_Mono',monospace] tabular-nums">
                  {currentStats.withoutSepPct}
                </span>
                <span className="text-xs font-bold text-amber-600/80 dark:text-amber-300/80 font-['JetBrains_Mono',monospace] tabular-nums">
                  ({currentStats.withoutSepCount})
                </span>
              </div>
              <div className="text-[10px] text-amber-700/80 dark:text-amber-300/80 tabular-nums">
                {currentStats.uniqueClientsCount}{' '}
                {currentStats.uniqueClientsCount === 1 ? 'cliente único' : 'clientes únicos'}
              </div>
            </div>
          </div>

          {/* Distribution Progress Bar + Peak Highlight */}
          <div className="p-3 sm:p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-2.5">
            <div className="flex flex-wrap items-center justify-between gap-2 text-[11px]">
              <span className="font-bold uppercase tracking-wider text-slate-700 dark:text-slate-200">
                Taxa de separação do período
              </span>
              <div className="flex flex-wrap items-center gap-3 font-['JetBrains_Mono',monospace] tabular-nums text-slate-500 dark:text-slate-400">
                {currentStats.peakDay && (
                  <span className="inline-flex items-center gap-1 text-slate-700 dark:text-slate-200 font-semibold">
                    <Flame className="w-3.5 h-3.5 text-amber-500" />
                    Pico: {currentStats.peakDay.dateLabel} ({currentStats.peakDay.totalTracked})
                  </span>
                )}
                <span>
                  {currentStats.separatedCount} de {currentStats.totalTracked} pedido(s)
                </span>
              </div>
            </div>
            <div className="h-3 w-full rounded-full overflow-hidden bg-slate-200 dark:bg-slate-800 flex">
              {currentStats.totalTracked > 0 && (
                <>
                  <div
                    className="h-full bg-emerald-500 transition-all duration-300"
                    style={{ width: `${currentStats.separatedPctNum}%` }}
                  />
                  <div
                    className="h-full bg-amber-400 transition-all duration-300"
                    style={{ width: `${currentStats.withoutSepPctNum}%` }}
                  />
                </>
              )}
            </div>
            <div className="flex flex-wrap items-center gap-4 text-[10px] font-semibold text-slate-500 dark:text-slate-400">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-emerald-500" />
                Separados ({currentStats.separatedCount})
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-2.5 h-2.5 rounded-sm bg-amber-400" />
                Sem separador ({currentStats.withoutSepCount})
              </span>
              {currentStats.priorityTotal > 0 && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-red-500" />
                  Com prioridade ({currentStats.priorityTotal})
                </span>
              )}
            </div>
          </div>

          {/* Monthly Evolution Chart (always helpful when >= 2 months, or compact overview) */}
          {monthSummaries.length >= 2 && (
            <div className="p-3 sm:p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                  Comparativo por mês
                </h4>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Clique em um mês para detalhar
                </span>
              </div>
              <div className="overflow-x-auto pb-1">
                <div className="flex items-end gap-2.5 min-w-max h-44 pt-5 px-1">
                  {monthSummaries.map(m => {
                    const isSelected = activeMonthKey === m.monthKey;
                    const totalH = Math.max(8, (m.stats.totalTracked / maxMonthOrders) * 100);
                    const sepShare =
                      m.stats.totalTracked > 0
                        ? (m.stats.separatedCount / m.stats.totalTracked) * 100
                        : 0;
                    const unsepShare = 100 - sepShare;
                    return (
                      <button
                        key={m.monthKey}
                        type="button"
                        onClick={() => handleSelectMonth(isSelected ? 'all' : m.monthKey)}
                        title={`${m.labelLong}: ${m.stats.totalTracked} pedido(s), ${m.stats.separatedCount} separado(s), ${m.stats.withoutSepCount} sem sep.`}
                        className={`group flex flex-col items-center gap-1.5 w-16 sm:w-20 h-full justify-end rounded-xl px-1.5 py-2 transition cursor-pointer ${
                          isSelected
                            ? 'bg-blue-50 dark:bg-blue-950/40 ring-1 ring-blue-500'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                        }`}
                      >
                        <span className="text-[11px] font-extrabold text-slate-800 dark:text-slate-100 font-['JetBrains_Mono',monospace] tabular-nums">
                          {m.stats.totalTracked}
                        </span>
                        <div className="w-8 sm:w-10 flex-1 flex flex-col justify-end">
                          <div
                            className="w-full rounded-t-md overflow-hidden flex flex-col-reverse bg-slate-100 dark:bg-slate-800 transition-all"
                            style={{ height: `${totalH}%` }}
                          >
                            <div
                              className="w-full bg-emerald-500 group-hover:bg-emerald-400 transition-colors"
                              style={{ height: `${sepShare}%` }}
                            />
                            <div
                              className="w-full bg-amber-400 group-hover:bg-amber-300 transition-colors"
                              style={{ height: `${unsepShare}%` }}
                            />
                          </div>
                        </div>
                        <div className="text-center leading-tight">
                          <div
                            className={`text-[11px] font-bold ${
                              isSelected ? 'text-blue-700 dark:text-blue-300' : 'text-slate-700 dark:text-slate-200'
                            }`}
                          >
                            {m.labelShort}
                          </div>
                          <div className="text-[9px] text-slate-400 dark:text-slate-500 tabular-nums">
                            {m.stats.sheetsCount} plan.
                          </div>
                        </div>
                      </button>
                    );
                  })}
                </div>
              </div>
            </div>
          )}

          {/* Daily Chart when a specific month is selected */}
          {activeMonthSummary && currentStats.days.length > 0 && (
            <div className="p-3 sm:p-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 space-y-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                  Evolução diária · {activeMonthSummary.labelLong}
                </h4>
                <span className="text-[11px] text-slate-500 dark:text-slate-400">
                  Clique em um dia para ver os detalhes
                </span>
              </div>

              <div className="overflow-x-auto pb-1">
                <div className="flex items-end gap-1.5 min-w-max h-40 pt-4 px-1">
                  {currentStats.days.map(d => {
                    const isSelectedDay = selectedDayKey === d.dateKey;
                    const barH = d.totalTracked > 0 ? Math.max(10, (d.totalTracked / maxDayOrders) * 100) : 4;
                    const sepShare = d.totalTracked > 0 ? (d.separatedCount / d.totalTracked) * 100 : 0;
                    const unsepShare = d.totalTracked > 0 ? 100 - sepShare : 0;
                    return (
                      <button
                        key={d.dateKey}
                        type="button"
                        onClick={() => setSelectedDayKey(isSelectedDay ? null : d.dateKey)}
                        title={`${d.dateLabel}: ${d.totalTracked} pedido(s) (${d.separatedCount} sep. / ${d.withoutSepCount} sem sep.)`}
                        className={`flex flex-col items-center gap-1 w-10 h-full justify-end rounded-lg px-0.5 py-1.5 transition cursor-pointer ${
                          isSelectedDay
                            ? 'bg-blue-50 dark:bg-blue-950/40 ring-1 ring-blue-500'
                            : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                        }`}
                      >
                        <span className="text-[10px] font-bold text-slate-700 dark:text-slate-200 font-['JetBrains_Mono',monospace] tabular-nums leading-none">
                          {d.totalTracked}
                        </span>
                        <div className="w-5 flex-1 flex flex-col justify-end relative">
                          {d.priorityTotal > 0 && (
                            <span
                              className="w-1.5 h-1.5 rounded-full bg-red-500 mx-auto mb-0.5 shrink-0"
                              title={`${d.priorityTotal} prioridade(s)`}
                            />
                          )}
                          <div
                            className="w-full rounded-t overflow-hidden flex flex-col-reverse bg-slate-200 dark:bg-slate-800"
                            style={{ height: `${barH}%` }}
                          >
                            {d.totalTracked > 0 && (
                              <>
                                <div className="w-full bg-emerald-500" style={{ height: `${sepShare}%` }} />
                                <div className="w-full bg-amber-400" style={{ height: `${unsepShare}%` }} />
                              </>
                            )}
                          </div>
                        </div>
                        <span className="text-[9px] font-semibold text-slate-500 dark:text-slate-400 font-['JetBrains_Mono',monospace] tabular-nums">
                          {d.shortDay}
                        </span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {activeDayDetail && (
                <div className="p-3 rounded-xl border border-blue-200 dark:border-blue-900/70 bg-blue-50/50 dark:bg-blue-950/30 flex flex-col sm:flex-row sm:items-center justify-between gap-2.5">
                  <div className="space-y-0.5 text-xs">
                    <div className="font-extrabold text-slate-900 dark:text-white font-['JetBrains_Mono',monospace] tabular-nums">
                      {activeDayDetail.dateLabel}
                      {activeDayDetail.sheetCount > 1 && (
                        <span className="ml-2 text-[10px] font-sans font-bold text-blue-700 dark:text-blue-300">
                          ({activeDayDetail.sheetCount} planilhas arquivadas)
                        </span>
                      )}
                    </div>
                    <div className="text-slate-600 dark:text-slate-300 tabular-nums">
                      <strong>{activeDayDetail.totalTracked}</strong> pedido(s) ·{' '}
                      <span className="text-emerald-700 dark:text-emerald-400 font-semibold">
                        {activeDayDetail.separatedCount} sep.
                      </span>{' '}
                      ·{' '}
                      <span className="text-amber-700 dark:text-amber-400 font-semibold">
                        {activeDayDetail.withoutSepCount} sem sep.
                      </span>
                      {activeDayDetail.priorityTotal > 0 && (
                        <>
                          {' '}
                          ·{' '}
                          <span className="text-red-600 dark:text-red-400 font-semibold">
                            {activeDayDetail.priorityTotal} prio.
                          </span>
                        </>
                      )}
                      {activeDayDetail.topSeparator && (
                        <>
                          {' '}
                          · Destaque: <strong>{activeDayDetail.topSeparator}</strong> ({activeDayDetail.topSeparatorCount})
                        </>
                      )}
                    </div>
                  </div>
                  <div className="flex items-center gap-1.5 shrink-0 flex-wrap">
                    {activeDayDetail.sheetIds.map((sId, idx) => (
                      <button
                        key={sId}
                        type="button"
                        onClick={() => onOpenSheet(sId)}
                        className="h-7 px-2.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-[11px] font-bold inline-flex items-center gap-1 cursor-pointer"
                      >
                        <ExternalLink className="w-3 h-3" />
                        <span>
                          {activeDayDetail.sheetIds.length > 1 ? `Abrir planilha #${idx + 1}` : 'Abrir planilha'}
                        </span>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </div>
          )}

          {/* Consolidated Table by Month (when viewing "Todos os meses") */}
          {activeMonthKey === 'all' && monthSummaries.length > 0 && (
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="px-3 sm:px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 flex items-center justify-between gap-2">
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                  Resumo consolidado por mês
                </h4>
                <span className="text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                  {monthSummaries.length} {monthSummaries.length === 1 ? 'mês' : 'meses'}
                </span>
              </div>
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs">
                  <thead>
                    <tr className="border-b border-slate-200 dark:border-slate-800 text-[10px] font-bold uppercase tracking-wider text-slate-500 dark:text-slate-400">
                      <th className="py-2 px-3">Mês</th>
                      <th className="py-2 px-3 text-right">Plan.</th>
                      <th className="py-2 px-3 text-right">Pedidos</th>
                      <th className="py-2 px-3 text-right">Separados</th>
                      <th className="py-2 px-3 text-right">Sem sep.</th>
                      <th className="py-2 px-3 text-right">Prio.</th>
                      <th className="py-2 px-3 text-right">Média/Plan.</th>
                      <th className="py-2 px-3">Destaque</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                    {[...monthSummaries].reverse().map(m => {
                      const topSep = m.stats.bySeparator[0];
                      const sepColor = topSep ? getSeparatorColor(topSep.name) : null;
                      return (
                        <tr
                          key={m.monthKey}
                          onClick={() => handleSelectMonth(m.monthKey)}
                          className="hover:bg-blue-50/50 dark:hover:bg-blue-950/20 cursor-pointer transition"
                        >
                          <td className="py-2.5 px-3 font-bold text-slate-900 dark:text-white whitespace-nowrap">
                            {m.labelLong}
                          </td>
                          <td className="py-2.5 px-3 text-right font-['JetBrains_Mono',monospace] tabular-nums text-slate-600 dark:text-slate-300">
                            {m.stats.sheetsCount}
                          </td>
                          <td className="py-2.5 px-3 text-right font-['JetBrains_Mono',monospace] tabular-nums font-bold text-slate-900 dark:text-white">
                            {m.stats.totalTracked}
                          </td>
                          <td className="py-2.5 px-3 text-right font-['JetBrains_Mono',monospace] tabular-nums text-emerald-700 dark:text-emerald-400 whitespace-nowrap">
                            {m.stats.separatedCount} ({m.stats.separatedPct})
                          </td>
                          <td className="py-2.5 px-3 text-right font-['JetBrains_Mono',monospace] tabular-nums text-amber-700 dark:text-amber-400 whitespace-nowrap">
                            {m.stats.withoutSepCount}
                          </td>
                          <td className="py-2.5 px-3 text-right font-['JetBrains_Mono',monospace] tabular-nums text-red-600 dark:text-red-400">
                            {m.stats.priorityTotal}
                          </td>
                          <td className="py-2.5 px-3 text-right font-['JetBrains_Mono',monospace] tabular-nums text-slate-600 dark:text-slate-300">
                            {formatDecimal(m.stats.avgPerSheet)}
                          </td>
                          <td className="py-2.5 px-3 whitespace-nowrap">
                            {topSep ? (
                              <span
                                className={`text-[11px] font-bold uppercase ${
                                  sepColor?.text || 'text-slate-700 dark:text-slate-200'
                                }`}
                              >
                                {topSep.name}{' '}
                                <span className="font-['JetBrains_Mono',monospace] tabular-nums text-slate-500 dark:text-slate-400 font-semibold">
                                  ({topSep.count})
                                </span>
                              </span>
                            ) : (
                              <span className="text-slate-400">—</span>
                            )}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Split Grid: Separators Ranking + Top Clients */}
          <div className="grid grid-cols-1 xl:grid-cols-3 gap-4">
            {/* Ranking por Separador */}
            <div className="xl:col-span-2 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden">
              <div className="px-3 sm:px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 flex flex-wrap items-center justify-between gap-2">
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-800 dark:text-slate-100">
                  Desempenho por separador
                </h4>
                <div className="inline-flex items-center gap-1.5">
                  <ArrowUpDown className="w-3 h-3 text-slate-400" />
                  <select
                    value={sepSort}
                    onChange={e => setSepSort(e.target.value as SeparatorSortKey)}
                    aria-label="Ordenar separadores"
                    className="h-7 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 px-2 text-[11px] font-bold text-slate-700 dark:text-slate-200 outline-none focus:border-blue-500 cursor-pointer"
                  >
                    <option value="count">Mais pedidos</option>
                    <option value="avg">Maior média/planilha</option>
                    <option value="priority">Mais prioridades</option>
                    <option value="name">Ordem alfabética</option>
                  </select>
                </div>
              </div>

              {sortedSeparators.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 text-center py-8">
                  Nenhum pedido com separador atribuído neste período.
                </p>
              ) : (
                <div className="divide-y divide-slate-200 dark:divide-slate-800">
                  {sortedSeparators.map((sepItem, idx) => {
                    const sepColor = getSeparatorColor(sepItem.name);
                    const isSepExpanded = expandedSepName === sepItem.name;
                    return (
                      <div key={sepItem.name} className="bg-white dark:bg-slate-900">
                        <button
                          type="button"
                          onClick={() => setExpandedSepName(isSepExpanded ? null : sepItem.name)}
                          className="w-full px-3 sm:px-4 py-2.5 text-left hover:bg-slate-50 dark:hover:bg-slate-800/40 transition space-y-1.5 cursor-pointer"
                        >
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <div className="flex items-center gap-2 min-w-0">
                              <span className="text-[10px] font-extrabold text-slate-400 dark:text-slate-500 font-['JetBrains_Mono',monospace] tabular-nums w-5 shrink-0">
                                #{idx + 1}
                              </span>
                              <span
                                className={`w-2.5 h-2.5 rounded-full shrink-0 ${sepColor?.dot || 'bg-blue-600'}`}
                                aria-hidden="true"
                              />
                              <span
                                className={`text-xs font-bold uppercase truncate ${
                                  sepColor?.text || 'text-slate-900 dark:text-slate-100'
                                }`}
                              >
                                {sepItem.name}
                              </span>
                              {sepItem.priorityCount > 0 && (
                                <span className="text-[10px] font-bold text-red-600 dark:text-red-400 tabular-nums shrink-0">
                                  · {sepItem.priorityCount} prio.
                                </span>
                              )}
                            </div>
                            <span className="text-[11px] font-['JetBrains_Mono',monospace] tabular-nums text-slate-600 dark:text-slate-300">
                              <strong className="text-slate-900 dark:text-white">{sepItem.count}</strong>{' '}
                              {sepItem.count === 1 ? 'pedido' : 'pedidos'} (
                              {formatPct(sepItem.count, currentStats.separatedCount)} sep. ·{' '}
                              {formatPct(sepItem.count, currentStats.totalTracked)} total)
                            </span>
                          </div>
                          <div className="h-1.5 w-full rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                            <div
                              className={`h-full rounded-full ${sepColor?.dot || 'bg-blue-600'}`}
                              style={{ width: `${Math.max(sepItem.pctOfSeparated, 2)}%` }}
                            />
                          </div>
                          <div className="flex flex-wrap items-center justify-between gap-2 text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                            <span>
                              {sepItem.sheetsActive} {sepItem.sheetsActive === 1 ? 'planilha' : 'planilhas'} ·{' '}
                              {sepItem.daysActive} {sepItem.daysActive === 1 ? 'dia ativo' : 'dias ativos'} ·{' '}
                              média <strong>{formatDecimal(sepItem.avgPerSheet)}</strong>/plan.
                            </span>
                            <span className="text-blue-600 dark:text-blue-400 font-semibold">
                              {isSepExpanded ? 'Ocultar dias' : 'Ver por dia'}
                            </span>
                          </div>
                        </button>

                        {isSepExpanded && sepItem.dailyEntries.length > 0 && (
                          <div className="px-3 sm:px-4 pb-3 pt-1 bg-slate-50/70 dark:bg-slate-950/40">
                            <div className="flex flex-wrap gap-1.5">
                              {sepItem.dailyEntries.map(entry => (
                                <span
                                  key={entry.dateKey}
                                  className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-[10px] font-['JetBrains_Mono',monospace] tabular-nums text-slate-700 dark:text-slate-200"
                                >
                                  {entry.shortDay}: <strong>{entry.count}</strong>
                                </span>
                              ))}
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>

            {/* Top 10 Clientes */}
            <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 overflow-hidden flex flex-col">
              <div className="px-3 sm:px-4 py-2.5 border-b border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/50 flex items-center justify-between gap-2">
                <h4 className="text-xs font-extrabold uppercase tracking-wider text-slate-800 dark:text-slate-100 inline-flex items-center gap-1.5">
                  <Users className="w-3.5 h-3.5 text-blue-600 dark:text-blue-400" />
                  <span>Top clientes</span>
                </h4>
                <span className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                  {currentStats.uniqueClientsCount} únicos
                </span>
              </div>

              {currentStats.topClients.length === 0 ? (
                <p className="text-xs text-slate-500 dark:text-slate-400 text-center py-8">
                  Nenhum cliente registrado neste período.
                </p>
              ) : (
                <div className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {currentStats.topClients.map((client, idx) => (
                    <div
                      key={client.key}
                      className="px-3 sm:px-4 py-2 flex items-center justify-between gap-2"
                    >
                      <div className="flex items-center gap-2 min-w-0">
                        <span className="text-[10px] font-extrabold text-slate-400 dark:text-slate-500 font-['JetBrains_Mono',monospace] tabular-nums w-4 shrink-0">
                          {idx + 1}
                        </span>
                        <div className="min-w-0">
                          <div
                            className="text-[11px] font-bold text-slate-800 dark:text-slate-100 truncate"
                            title={client.label}
                          >
                            {client.label}
                          </div>
                          <div className="text-[10px] text-slate-500 dark:text-slate-400 tabular-nums">
                            {client.daysCount} {client.daysCount === 1 ? 'dia' : 'dias'}
                            {client.priorityCount > 0 && (
                              <span className="text-red-600 dark:text-red-400 font-semibold">
                                {' '}
                                · {client.priorityCount} prio.
                              </span>
                            )}
                          </div>
                        </div>
                      </div>
                      <span className="px-2 py-0.5 rounded-md bg-slate-100 dark:bg-slate-800 text-[11px] font-extrabold text-slate-800 dark:text-slate-100 font-['JetBrains_Mono',monospace] tabular-nums shrink-0">
                        {client.count}
                      </span>
                    </div>
                  ))}
                </div>
              )}
            </div>
          </div>
        </>
      )}
    </div>
  );
};
