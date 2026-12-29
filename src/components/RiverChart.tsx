import { useMemo, useState } from 'react';
import {
  Area,
  AreaChart,
  CartesianGrid,
  ReferenceLine,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from 'recharts';
import { THRESHOLDS } from '../shared/constants';
import type { RiverReading } from '../shared/types';
import { formatMeters } from '../utils/audio';

type TimeRange = '24h' | '48h' | '72h' | '7d' | '30d' | 'all';

interface RiverChartProps {
  readings: RiverReading[];
  isDark: boolean;
  loading: boolean;
  historyStart?: string;
  historyEnd?: string;
  totalCount?: number;
}

const RANGE_OPTIONS: Array<{ id: TimeRange; label: string; count: number | null }> = [
  { id: '24h', label: '24 h', count: 24 },
  { id: '48h', label: '48 h', count: 48 },
  { id: '72h', label: '3 días', count: 72 },
  { id: '7d', label: '1 sem.', count: 168 },
  { id: '30d', label: '1 mes', count: 720 },
  { id: 'all', label: 'Todo', count: null },
];

const MAX_CHART_POINTS = 260;

function downsampleReadings(items: RiverReading[], maxPoints: number): RiverReading[] {
  if (items.length <= maxPoints) return items;
  const bucketCount = Math.floor((maxPoints - 2) / 2);
  const bucketSize = (items.length - 2) / bucketCount;
  const sampled: RiverReading[] = [items[0]];

  for (let i = 0; i < bucketCount; i++) {
    const start = Math.floor(1 + i * bucketSize);
    const end = Math.min(items.length - 1, Math.floor(1 + (i + 1) * bucketSize));
    if (start >= end) continue;
    let minIdx = start;
    let maxIdx = start;
    for (let j = start + 1; j < end; j++) {
      if (items[j].altura < items[minIdx].altura) minIdx = j;
      if (items[j].altura > items[maxIdx].altura) maxIdx = j;
    }
    if (minIdx === maxIdx) {
      sampled.push(items[minIdx]);
    } else if (minIdx < maxIdx) {
      sampled.push(items[minIdx], items[maxIdx]);
    } else {
      sampled.push(items[maxIdx], items[minIdx]);
    }
  }

  sampled.push(items[items.length - 1]);
  return sampled;
}

interface PortStats {
  min: number;
  max: number;
  avg: number;
}

function computeStats(values: number[]): PortStats | null {
  if (values.length === 0) return null;
  let min = Number.POSITIVE_INFINITY;
  let max = Number.NEGATIVE_INFINITY;
  let sum = 0;
  for (const v of values) {
    if (v < min) min = v;
    if (v > max) max = v;
    sum += v;
  }
  return {
    min,
    max,
    avg: sum / values.length,
  };
}

export function RiverChart({
  readings,
  isDark,
  loading,
  historyStart,
  historyEnd,
  totalCount,
}: RiverChartProps) {
  const [range, setRange] = useState<TimeRange>('72h');
  const [showLocal, setShowLocal] = useState(true);
  const [showBoca, setShowBoca] = useState(true);

  const isWideRange = range === '7d' || range === '30d' || range === 'all';

  const { chartData, localStats, bocaStats } = useMemo(() => {
    const option = RANGE_OPTIONS.find((r) => r.id === range);
    const slice = option?.count ? readings.slice(-option.count) : readings;

    const localVals: number[] = [];
    const bocaVals: number[] = [];
    for (const r of slice) {
      if (Number.isFinite(r.altura)) localVals.push(r.altura);
      if (r.alturaBoca !== null && Number.isFinite(r.alturaBoca)) bocaVals.push(r.alturaBoca);
    }

    const sampled = downsampleReadings(slice, MAX_CHART_POINTS);
    const mapped = sampled.map((r) => {
      const dm = r.fecha.slice(0, 5);
      return {
        ...r,
        axisLabel: isWideRange ? dm : `${dm} ${r.hora.slice(0, 5)}`,
        fullLabel: `${r.fecha} · ${r.hora.slice(0, 5)} hs`,
      };
    });

    return {
      chartData: mapped,
      localStats: computeStats(localVals),
      bocaStats: computeStats(bocaVals),
    };
  }, [readings, range, isWideRange]);

  const yDomain = useMemo<[number, number]>(() => {
    const vals: number[] = [];
    for (const d of chartData) {
      if (showLocal && Number.isFinite(d.altura)) vals.push(d.altura);
      if (showBoca && d.alturaBoca !== null && Number.isFinite(d.alturaBoca)) vals.push(d.alturaBoca);
    }
    if (vals.length === 0) return [0, 4.5];
    const min = Math.min(...vals);
    const max = Math.max(...vals);
    const lo = Math.max(0, Math.floor((min - 0.3) * 10) / 10);
    const hi = Math.max(lo + 0.8, Math.ceil((max + 0.35) * 10) / 10);
    return [lo, hi];
  }, [chartData, showLocal, showBoca]);

  const handleToggle = (port: 'local' | 'boca') => {
    if (port === 'local') {
      if (showLocal && !showBoca) return;
      setShowLocal((v) => !v);
    } else {
      if (showBoca && !showLocal) return;
      setShowBoca((v) => !v);
    }
  };

  const gridStroke = isDark ? '#1e293b' : '#e2e8f0';
  const tickColor = isDark ? '#94a3b8' : '#64748b';
  const formattedTotal = typeof totalCount === 'number' ? totalCount.toLocaleString('es-AR') : null;

  return (
    <section id="evolucion" className="scroll-mt-20 space-y-5">
      <div className="flex flex-col xl:flex-row xl:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-white">
            Evolución horaria
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Lecturas históricas y en vivo de Puerto Local y Puerto Boca con niveles de alerta.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-3">
          <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
            <button
              type="button"
              onClick={() => handleToggle('local')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                showLocal
                  ? 'bg-white dark:bg-slate-800 text-sky-700 dark:text-sky-400 shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Puerto Local
            </button>
            <button
              type="button"
              onClick={() => handleToggle('boca')}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                showBoca
                  ? 'bg-white dark:bg-slate-800 text-teal-700 dark:text-teal-400 shadow-xs'
                  : 'text-slate-500 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              Puerto Boca
            </button>
          </div>

          <div className="flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 overflow-x-auto max-w-full">
            {RANGE_OPTIONS.map((opt) => (
              <button
                key={opt.id}
                type="button"
                onClick={() => setRange(opt.id)}
                className={`px-2.5 sm:px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                  range === opt.id
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                    : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>
      </div>

      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-4 sm:p-6">
        {loading && chartData.length === 0 ? (
          <div className="h-[320px] flex items-center justify-center text-sm text-slate-500 dark:text-slate-400">
            Cargando serie horaria oficial...
          </div>
        ) : chartData.length === 0 ? (
          <div className="h-[320px] flex items-center justify-center text-sm text-slate-500 dark:text-slate-400">
            Sin datos horarios disponibles en este momento.
          </div>
        ) : (
          <div className="h-[320px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={chartData} margin={{ top: 12, right: 12, left: -12, bottom: 4 }}>
                <defs>
                  <linearGradient id="localGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={isDark ? '#38bdf8' : '#0369a1'} stopOpacity={0.22} />
                    <stop offset="95%" stopColor={isDark ? '#38bdf8' : '#0369a1'} stopOpacity={0.01} />
                  </linearGradient>
                  <linearGradient id="bocaGrad" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor={isDark ? '#2dd4bf' : '#0f766e'} stopOpacity={0.18} />
                    <stop offset="95%" stopColor={isDark ? '#2dd4bf' : '#0f766e'} stopOpacity={0.01} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke={gridStroke} vertical={false} />
                <XAxis
                  dataKey="axisLabel"
                  tick={{ fill: tickColor, fontSize: 11, fontFamily: 'JetBrains Mono' }}
                  tickLine={false}
                  axisLine={{ stroke: gridStroke }}
                  minTickGap={42}
                />
                <YAxis
                  domain={yDomain}
                  tick={{ fill: tickColor, fontSize: 11, fontFamily: 'JetBrains Mono' }}
                  tickLine={false}
                  axisLine={false}
                  tickFormatter={(v: number) => `${v.toFixed(1).replace('.', ',')}`}
                />
                <Tooltip
                  contentStyle={{
                    backgroundColor: isDark ? '#0f172a' : '#ffffff',
                    borderColor: isDark ? '#334155' : '#cbd5e1',
                    borderRadius: '10px',
                    fontSize: '12px',
                    fontFamily: 'JetBrains Mono',
                    color: isDark ? '#f1f5f9' : '#0f172a',
                  }}
                  labelFormatter={(_label, payload) => {
                    const entry = payload?.[0]?.payload as { fullLabel?: string } | undefined;
                    return entry?.fullLabel || String(_label ?? '');
                  }}
                  formatter={(value: unknown, name: unknown) => [
                    formatMeters(typeof value === 'number' ? value : Number(value)),
                    String(name),
                  ]}
                />

                {showLocal && yDomain[1] >= THRESHOLDS.local.alerta && (
                  <ReferenceLine
                    y={THRESHOLDS.local.alerta}
                    stroke="#d97706"
                    strokeDasharray="4 4"
                    label={{
                      value: 'Alerta Local 3,50 m',
                      position: 'insideTopRight',
                      fill: isDark ? '#fbbf24' : '#b45309',
                      fontSize: 11,
                    }}
                  />
                )}
                {showLocal && yDomain[1] >= THRESHOLDS.local.evacuacion && (
                  <ReferenceLine
                    y={THRESHOLDS.local.evacuacion}
                    stroke="#dc2626"
                    strokeDasharray="4 4"
                    label={{
                      value: 'Evacuación Local 3,80 m',
                      position: 'insideBottomRight',
                      fill: isDark ? '#f87171' : '#b91c1c',
                      fontSize: 11,
                    }}
                  />
                )}

                {showLocal && (
                  <Area
                    type="monotone"
                    dataKey="altura"
                    name="Puerto Local"
                    stroke={isDark ? '#38bdf8' : '#0369a1'}
                    strokeWidth={2.25}
                    fill="url(#localGrad)"
                    dot={false}
                    activeDot={{ r: 4 }}
                  />
                )}
                {showBoca && (
                  <Area
                    type="monotone"
                    dataKey="alturaBoca"
                    name="Puerto Boca"
                    stroke={isDark ? '#2dd4bf' : '#0f766e'}
                    strokeWidth={2}
                    fill="url(#bocaGrad)"
                    dot={false}
                    activeDot={{ r: 4 }}
                    connectNulls
                  />
                )}
              </AreaChart>
            </ResponsiveContainer>
          </div>
        )}

        {(showLocal && localStats) || (showBoca && bocaStats) ? (
          <div className="mt-4 pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-xs text-slate-600 dark:text-slate-400">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5 font-mono tabular-nums">
              {showLocal && localStats && (
                <span>
                  <span className="font-sans font-medium text-sky-700 dark:text-sky-400">Local:</span>{' '}
                  mín {formatMeters(localStats.min)} · prom {formatMeters(localStats.avg)} · máx{' '}
                  {formatMeters(localStats.max)}
                </span>
              )}
              {showLocal && localStats && showBoca && bocaStats && (
                <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">
                  |
                </span>
              )}
              {showBoca && bocaStats && (
                <span>
                  <span className="font-sans font-medium text-teal-700 dark:text-teal-400">Boca:</span>{' '}
                  mín {formatMeters(bocaStats.min)} · prom {formatMeters(bocaStats.avg)} · máx{' '}
                  {formatMeters(bocaStats.max)}
                </span>
              )}
            </div>
            {historyStart && historyEnd && formattedTotal && (
              <span className="text-slate-500 dark:text-slate-400 font-mono tabular-nums shrink-0">
                {historyStart} – {historyEnd} · {formattedTotal} lecturas
              </span>
            )}
          </div>
        ) : null}

        <div className="mt-2.5 flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-slate-500 dark:text-slate-400">
          <span className="tabular-nums">Puerto Local: Alerta 3,50 m · Evacuación 3,80 m</span>
          <span aria-hidden="true">·</span>
          <span className="tabular-nums">Puerto Boca: Alerta 2,90 m · Evacuación 3,15 m</span>
        </div>
      </div>
    </section>
  );
}
