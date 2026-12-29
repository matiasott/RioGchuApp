import { CloudRain, TrendingDown, TrendingUp, Waves, Wind } from 'lucide-react';
import type { WeatherFloodResponse } from '../shared/types';

interface WeatherFloodCardProps {
  data: WeatherFloodResponse | null;
  loading: boolean;
}

function DischargeMiniChart({ points }: { points: WeatherFloodResponse['discharge']['points'] }) {
  if (points.length < 3) return null;
  const maxVal = Math.max(10, ...points.map((p) => p.discharge));
  const todayIdx = points.reduce((last, p, i) => (!p.isForecast ? i : last), 0);

  return (
    <div className="space-y-1.5">
      <div className="flex items-end gap-[3px] h-12 w-full" aria-label="Pronóstico de caudal 14 días">
        {points.map((p, i) => {
          const pct = Math.max(6, Math.round((p.discharge / maxVal) * 100));
          const isToday = i === todayIdx;
          return (
            <div
              key={p.dateIso}
              title={`${p.label}${p.isForecast ? ' (pronóstico)' : ''}: ${p.discharge.toLocaleString('es-AR')} m³/s`}
              className={`flex-1 rounded-t-xs transition-all ${
                isToday
                  ? 'bg-sky-600 dark:bg-sky-400'
                  : p.isForecast
                    ? 'bg-sky-300/90 dark:bg-sky-700/80'
                    : 'bg-slate-400/80 dark:bg-slate-500/80'
              }`}
              style={{ height: `${pct}%` }}
            />
          );
        })}
      </div>
      <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
        <span>{points[0].label}</span>
        <span>Hoy · pronóstico →</span>
        <span>{points[points.length - 1].label}</span>
      </div>
    </div>
  );
}

export function WeatherFloodCard({ data, loading }: WeatherFloodCardProps) {
  if (loading && !data) {
    return (
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-5 text-xs text-slate-500 dark:text-slate-400">
        Consultando lluvia, viento (Sudestada) y pronóstico de caudal...
      </div>
    );
  }

  if (!data || !data.success) return null;

  const { current, rain, sudestadaForecast, discharge } = data;
  const sudAlert = current.sudestadaNow || sudestadaForecast.activeInNext72h;

  return (
    <div className="grid grid-cols-1 lg:grid-cols-3 gap-4 items-stretch">
      {/* 1. Lluvia y saturación del suelo */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-5 flex flex-col justify-between gap-3">
        <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
            <CloudRain className="w-4 h-4 text-sky-600 dark:text-sky-400" />
            Lluvia y suelo
          </span>
          <span>Open-Meteo</span>
        </div>

        <div className="grid grid-cols-2 gap-3">
          <div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Últimos 3 días</div>
            <div className="font-mono text-2xl font-bold text-slate-900 dark:text-white tabular-nums mt-0.5">
              {rain.past72hMm.toFixed(0)} <span className="text-sm font-normal text-slate-500">mm</span>
            </div>
          </div>
          <div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400">Próximos 3 días</div>
            <div className="font-mono text-2xl font-bold text-sky-700 dark:text-sky-400 tabular-nums mt-0.5">
              {rain.next72hMm.toFixed(0)} <span className="text-sm font-normal text-slate-500">mm</span>
            </div>
          </div>
        </div>

        <p className="text-xs text-slate-600 dark:text-slate-400 leading-snug pt-2 border-t border-slate-100 dark:border-slate-800">
          {rain.saturated
            ? 'Suelo húmedo o saturado: cualquier lluvia fuerte escurre más rápido hacia arroyos y el río.'
            : 'Sin saturación reciente por lluvia local en los últimos 3 días.'}
        </p>
      </div>

      {/* 2. Viento y detección de Sudestada */}
      <div
        className={`rounded-xl border p-5 flex flex-col justify-between gap-3 ${
          sudAlert
            ? 'border-amber-300 dark:border-amber-700/80 bg-amber-50/70 dark:bg-amber-950/20'
            : 'border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60'
        }`}
      >
        <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
            <Wind className={`w-4 h-4 ${sudAlert ? 'text-amber-600 dark:text-amber-400' : 'text-slate-500'}`} />
            Viento y Sudestada
          </span>
          <span>Open-Meteo</span>
        </div>

        <div className="flex items-end justify-between gap-3">
          <div>
            <div className="font-mono text-2xl font-bold text-slate-900 dark:text-white tabular-nums">
              {current.windSpeedKmh ?? '—'} <span className="text-sm font-normal text-slate-500">km/h</span>{' '}
              <span className="text-lg font-semibold text-sky-700 dark:text-sky-400">{current.windCompass}</span>
            </div>
            <div className="text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
              Ráfagas {current.windGustsKmh ?? '—'} km/h
              {current.pressureHpa !== null ? ` · ${current.pressureHpa} hPa` : ''}
            </div>
          </div>

          {current.windDirDeg !== null && (
            <div
              className="w-10 h-10 rounded-full border border-slate-300 dark:border-slate-700 flex items-center justify-center shrink-0"
              title={`Dirección actual: ${current.windCompass} (${current.windDirDeg}°)`}
            >
              <span
                className="text-sm font-bold text-sky-700 dark:text-sky-400 inline-block"
                style={{ transform: `rotate(${(current.windDirDeg + 180) % 360}deg)` }}
                aria-hidden="true"
              >
                ↑
              </span>
            </div>
          )}
        </div>

        <p className="text-xs leading-snug pt-2 border-t border-slate-200/70 dark:border-slate-800 text-slate-700 dark:text-slate-300">
          {current.sudestadaNow
            ? 'Sudestada activa: viento del SE/S frenando el desagüe hacia el río Uruguay.'
            : sudestadaForecast.activeInNext72h
              ? `Atención: se espera viento del ${sudestadaForecast.peakCompass} (ráfagas hasta ${sudestadaForecast.peakGustKmh} km/h) desde ${sudestadaForecast.firstLabel || 'las próximas horas'}.`
              : 'Sin viento de Sudestada previsto en las próximas 72 hs; el viento no frena la salida del agua.'}
        </p>
      </div>

      {/* 3. Pronóstico de caudal 14 días (GloFAS) */}
      <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-5 flex flex-col justify-between gap-3">
        <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
          <span className="inline-flex items-center gap-1.5 font-semibold text-slate-800 dark:text-slate-200">
            <Waves className="w-4 h-4 text-sky-600 dark:text-sky-400" />
            Tendencia de caudal (14 días)
          </span>
          <span>GloFAS</span>
        </div>

        <div className="flex items-center justify-between gap-2">
          <div className="inline-flex items-center gap-1.5 text-sm font-semibold text-slate-900 dark:text-white">
            {discharge.trend === 'sube' ? (
              <>
                <TrendingUp className="w-4 h-4 text-amber-600 dark:text-amber-400" />
                <span>Caudal en aumento</span>
              </>
            ) : discharge.trend === 'baja' ? (
              <>
                <TrendingDown className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />
                <span>Caudal bajando</span>
              </>
            ) : (
              <span>Caudal estable</span>
            )}
          </div>
          {discharge.latest !== null && (
            <span className="font-mono text-xs text-slate-500 dark:text-slate-400 tabular-nums">
              Hoy ~{Math.round(discharge.latest).toLocaleString('es-AR')} m³/s
            </span>
          )}
        </div>

        <DischargeMiniChart points={discharge.points} />
      </div>
    </div>
  );
}
