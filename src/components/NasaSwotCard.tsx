import { useState } from 'react';
import { ArrowDownRight, ArrowRight, ArrowUpRight, Info, Satellite } from 'lucide-react';
import type { SwotReachSummary, SwotResponse } from '../shared/types';
import { formatDelta, formatMeters } from '../utils/audio';

interface NasaSwotCardProps {
  data: SwotResponse | null;
  loading: boolean;
}

function SwotSparkline({ reach }: { reach: SwotReachSummary }) {
  const obs = reach.observations;
  if (obs.length < 2) {
    return <div className="h-20 flex items-center text-xs text-slate-400">Sin suficientes pasadas recientes.</div>;
  }

  const width = 520;
  const height = 96;
  const padX = 12;
  const padY = 12;
  const values = obs.map((o) => o.wse);
  const minVal = Math.min(...values);
  const maxVal = Math.max(...values);
  const span = Math.max(0.25, maxVal - minVal);

  const times = obs.map((o) => Date.parse(o.timeIso));
  const minT = times[0];
  const maxT = times[times.length - 1];
  const spanT = Math.max(1, maxT - minT);

  const pts = obs.map((o, i) => {
    const x = padX + ((times[i] - minT) / spanT) * (width - padX * 2);
    const y = height - padY - ((o.wse - minVal) / span) * (height - padY * 2);
    return { x, y, o };
  });

  const linePath = pts.map((p, i) => `${i === 0 ? 'M' : 'L'}${p.x.toFixed(1)},${p.y.toFixed(1)}`).join(' ');
  const areaPath = `${linePath} L${pts[pts.length - 1].x.toFixed(1)},${height - padY} L${pts[0].x.toFixed(1)},${height - padY} Z`;

  return (
    <div className="space-y-1">
      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-20 overflow-visible" aria-label="Evolución del río Uruguay">
        <defs>
          <linearGradient id="swotAreaGrad" x1="0" y1="0" x2="0" y2="1">
            <stop offset="0%" stopColor="rgb(14, 165, 233)" stopOpacity="0.22" />
            <stop offset="100%" stopColor="rgb(14, 165, 233)" stopOpacity="0.02" />
          </linearGradient>
        </defs>
        <path d={areaPath} fill="url(#swotAreaGrad)" />
        <path d={linePath} fill="none" stroke="rgb(2, 132, 199)" strokeWidth="2.2" strokeLinecap="round" strokeLinejoin="round" />
        {pts.map((p, i) => {
          const isLast = i === pts.length - 1;
          return (
            <circle
              key={`${p.o.timeIso}-${i}`}
              cx={p.x}
              cy={p.y}
              r={isLast ? 4 : 2.2}
              className={isLast ? 'fill-sky-600 dark:fill-sky-400 stroke-white dark:stroke-slate-900' : 'fill-sky-500/80 dark:fill-sky-400/80'}
              strokeWidth={isLast ? 1.5 : 0}
            >
              <title>{`${p.o.fullDateLabel}: ${formatMeters(p.o.wse)} · ancho ${p.o.width.toLocaleString('es-AR')} m`}</title>
            </circle>
          );
        })}
      </svg>
      <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
        <span>{obs[0].dateLabel}</span>
        <span>
          mín {formatMeters(minVal)} · máx {formatMeters(maxVal)}
        </span>
        <span>{obs[obs.length - 1].dateLabel}</span>
      </div>
    </div>
  );
}

export function NasaSwotCard({ data, loading }: NasaSwotCardProps) {
  const [showTech, setShowTech] = useState(false);
  const reaches = data?.reaches ?? [];
  const primary = reaches[0] ?? null;
  const upstream = reaches[reaches.length - 1] ?? null;

  const isRising = Boolean(
    (primary && primary.diffWse > 0.12) || (upstream && upstream.diffWse > 0.15),
  );
  const isFalling = Boolean(primary && primary.diffWse < -0.04 && !isRising);

  const statusHeadline = isRising
    ? 'Atención: el río Uruguay viene subiendo'
    : isFalling
      ? 'El río Uruguay está bajando · desagüe favorable'
      : 'El río Uruguay se mantiene estable';

  const statusDetail = isRising
    ? 'Cuando el Uruguay crece, hace de "tapón" en Puerto Boca y al Gualeguaychú le cuesta más bajar.'
    : isFalling
      ? 'No está frenando la salida del agua de Gualeguaychú en la desembocadura.'
      : 'Sin cambios bruscos aguas arriba en la última pasada satelital.';

  return (
    <section className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-5 sm:p-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-4">
        <div className="space-y-1 max-w-2xl">
          <div className="flex items-center gap-2 text-slate-900 dark:text-white">
            <Satellite className="w-4 h-4 text-sky-600 dark:text-sky-400" />
            <h3 className="text-base font-semibold tracking-tight">
              ¿El río Uruguay frena el desagüe? (NASA SWOT)
            </h3>
          </div>
          <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">
            Nuestro río desemboca en el <strong className="font-medium text-slate-800 dark:text-slate-200">río Uruguay</strong>. Si el Uruguay viene alto o creciendo (aunque en Gualeguaychú no llueva), frena la salida del agua y la crecida dura más.
          </p>
        </div>
        {primary?.latestDate && (
          <div className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums whitespace-nowrap shrink-0">
            Medición: {primary.latestDate.slice(0, 10)}
          </div>
        )}
      </div>

      {loading && !data ? (
        <div className="text-xs text-slate-500 dark:text-slate-400 py-3">
          Consultando el estado del río Uruguay desde satélite...
        </div>
      ) : !primary || reaches.length === 0 ? (
        <div className="text-xs text-slate-500 dark:text-slate-400 py-2">
          {data?.error || 'Sin datos satelitales del río Uruguay en este momento.'}
        </div>
      ) : (
        <div className="space-y-5">
          {/* Conclusión simple en lenguaje cotidiano */}
          <div
            className={`rounded-lg border px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 ${
              isRising
                ? 'border-amber-300 dark:border-amber-700 bg-amber-50/70 dark:bg-amber-950/20'
                : isFalling
                  ? 'border-emerald-200 dark:border-emerald-800/70 bg-emerald-50/60 dark:bg-emerald-950/20'
                  : 'border-slate-200 dark:border-slate-800 bg-slate-50/70 dark:bg-slate-950/40'
            }`}
          >
            <div className="space-y-0.5">
              <div className="text-sm font-semibold text-slate-900 dark:text-white inline-flex items-center gap-1.5">
                {isRising ? (
                  <ArrowUpRight className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                ) : isFalling ? (
                  <ArrowDownRight className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                ) : (
                  <ArrowRight className="w-4 h-4 text-slate-500" />
                )}
                <span>{statusHeadline}</span>
              </div>
              <p className="text-xs text-slate-600 dark:text-slate-300">{statusDetail}</p>
            </div>
            <div className="font-mono text-xs text-slate-700 dark:text-slate-200 tabular-nums shrink-0">
              {formatMeters(primary.latestWse)} · {formatDelta(primary.diffWse)}
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
            <div className="lg:col-span-7 space-y-2">
              <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Nivel del río Uruguay en los últimos 6 meses
              </div>
              <SwotSparkline reach={primary} />
            </div>

            <div className="lg:col-span-5 space-y-2.5">
              <div className="text-xs font-medium text-slate-700 dark:text-slate-300">
                Cómo baja el agua hacia nuestra desembocadura
              </div>
              <div className="divide-y divide-slate-100 dark:divide-slate-800 rounded-lg border border-slate-200 dark:border-slate-800">
                {[...reaches].reverse().map((r) => (
                  <div key={r.reachId} className="flex items-center justify-between gap-3 px-3.5 py-2.5 text-xs">
                    <div className="min-w-0">
                      <div className="font-medium text-slate-800 dark:text-slate-200 truncate">{r.shortLabel}</div>
                      <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {r.latestWidth ? `Ancho ~${r.latestWidth.toLocaleString('es-AR')} m` : 'Río Uruguay'}
                      </div>
                    </div>
                    <div className="text-right shrink-0">
                      <div className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                        {formatMeters(r.latestWse)}
                      </div>
                      <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums">
                        {formatDelta(r.diffWse)}
                      </div>
                    </div>
                  </div>
                ))}
              </div>
            </div>
          </div>

          <div className="pt-1">
            <button
              type="button"
              onClick={() => setShowTech((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200 cursor-pointer"
            >
              <Info className="w-3 h-3" />
              <span>{showTech ? 'Ocultar detalle técnico' : 'Ver detalle técnico'}</span>
            </button>
            {showTech && (
              <p className="mt-1.5 text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed max-w-3xl">
                {data?.datumNote} El satélite pasa aproximadamente cada 7 a 11 días por este corredor del río Uruguay (tramos SWORD {reaches.map((r) => r.reachId).join(', ')}) vía la API pública NASA PO.DAAC Hydrocron.
              </p>
            )}
          </div>
        </div>
      )}
    </section>
  );
}
