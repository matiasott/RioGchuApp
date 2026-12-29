import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ArrowDownRight,
  ArrowRight,
  ArrowUpRight,
  ExternalLink,
  Laptop,
  Moon,
  Phone,
  RefreshCw,
  Sun,
} from 'lucide-react';
import { AlertsPanel } from './components/AlertsPanel';
import { FloodMap } from './components/FloodMap';
import { NasaSwotCard } from './components/NasaSwotCard';
import { NewsSection } from './components/NewsSection';
import { RiverChart } from './components/RiverChart';
import { TopBar } from './components/TopBar';
import { WeatherFloodCard } from './components/WeatherFloodCard';
import {
  EMERGENCY_NUMBERS,
  GOOGLE_SHEET_URL,
  OFFICIAL_MILESTONES,
  OFFICIAL_RIVER_URL,
  THRESHOLDS,
} from './shared/constants';
import type {
  CommunityInfoItem,
  CriticalFacility,
  ElevationGridResponse,
  FacilitiesResponse,
  FloodMilestone,
  NeighborhoodSummary,
  NeighborhoodsResponse,
  NewsItem,
  RiverApiResponse,
  RiverReading,
  SwotResponse,
  UserAlert,
  WeatherFloodResponse,
} from './shared/types';
import {
  formatDelta,
  formatMeters,
  getOrCreateDeviceId,
  getStatusDotClass,
  getStatusLabel,
  getStatusTextClass,
  playAlertTone,
  triggerBrowserNotification,
} from './utils/audio';

type ThemeMode = 'light' | 'dark' | 'system';

const THEME_KEY = 'ggy_theme';
const LOCAL_ALERTS_CACHE = 'ggy_alerts_cache_v1';

function TrendIcon({ trend }: { trend: RiverReading['tendencia'] }) {
  if (trend === 'Crece') return <ArrowUpRight className="w-4 h-4 text-amber-600 dark:text-amber-400" />;
  if (trend === 'Baja') return <ArrowDownRight className="w-4 h-4 text-emerald-600 dark:text-emerald-400" />;
  return <ArrowRight className="w-4 h-4 text-slate-500" />;
}

export default function App() {
  const [deviceId] = useState<string>(() => getOrCreateDeviceId());
  const [theme, setTheme] = useState<ThemeMode>(() => {
    try {
      const saved = localStorage.getItem(THEME_KEY);
      if (saved === 'light' || saved === 'dark' || saved === 'system') return saved;
    } catch {
      // ignore
    }
    return 'system';
  });
  const [isDark, setIsDark] = useState<boolean>(() => {
    if (typeof document === 'undefined') return false;
    return document.documentElement.classList.contains('dark');
  });

  const [river, setRiver] = useState<RiverApiResponse | null>(null);
  const [riverLoading, setRiverLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);

  const [milestones, setMilestones] = useState<FloodMilestone[]>(OFFICIAL_MILESTONES);
  const [infoItems, setInfoItems] = useState<CommunityInfoItem[]>([]);
  const [news, setNews] = useState<NewsItem[]>([]);
  const [newsLoading, setNewsLoading] = useState(true);

  const [grid, setGrid] = useState<ElevationGridResponse | null>(null);
  const [gridLoading, setGridLoading] = useState(true);
  const [gridError, setGridError] = useState<string | null>(null);

  const [swot, setSwot] = useState<SwotResponse | null>(null);
  const [swotLoading, setSwotLoading] = useState(true);

  const [weatherFlood, setWeatherFlood] = useState<WeatherFloodResponse | null>(null);
  const [weatherLoading, setWeatherLoading] = useState(true);

  const [neighborhoods, setNeighborhoods] = useState<NeighborhoodSummary[]>([]);
  const [facilities, setFacilities] = useState<CriticalFacility[]>([]);

  const [alerts, setAlerts] = useState<UserAlert[]>(() => {
    try {
      const raw = localStorage.getItem(LOCAL_ALERTS_CACHE);
      const parsed = raw ? JSON.parse(raw) : [];
      return Array.isArray(parsed) ? (parsed as UserAlert[]) : [];
    } catch {
      return [];
    }
  });

  const [activeSection, setActiveSection] = useState('panorama');
  const [quotaExceeded, setQuotaExceeded] = useState(false);
  const notifiedIdsRef = useRef<Record<string, number>>({});
  const alertsRef = useRef<UserAlert[]>(alerts);

  useEffect(() => {
    alertsRef.current = alerts;
  }, [alerts]);

  // Tema claro / oscuro / sistema
  useEffect(() => {
    const media = window.matchMedia('(prefers-color-scheme: dark)');
    const apply = () => {
      const nextDark = theme === 'dark' || (theme === 'system' && media.matches);
      document.documentElement.classList.toggle('dark', nextDark);
      setIsDark(nextDark);
    };
    apply();
    try {
      localStorage.setItem(THEME_KEY, theme);
    } catch {
      // ignore
    }
    media.addEventListener('change', apply);
    return () => media.removeEventListener('change', apply);
  }, [theme]);

  // Escuchar aviso de cuota de Google Maps
  useEffect(() => {
    const handler = () => setQuotaExceeded(true);
    window.addEventListener('gmp-quota-exceeded', handler);
    return () => window.removeEventListener('gmp-quota-exceeded', handler);
  }, []);

  // Sección activa al desplazarse
  useEffect(() => {
    const ids = ['panorama', 'mapa', 'evolucion', 'alertas', 'noticias'];
    const observer = new IntersectionObserver(
      (entries) => {
        const visible = entries
          .filter((e) => e.isIntersecting)
          .sort((a, b) => b.intersectionRatio - a.intersectionRatio)[0];
        if (visible?.target.id) {
          setActiveSection(visible.target.id);
        }
      },
      { rootMargin: '-25% 0px -60% 0px', threshold: [0.1, 0.4] },
    );
    for (const id of ids) {
      const el = document.getElementById(id);
      if (el) observer.observe(el);
    }
    return () => observer.disconnect();
  }, []);

  const persistAlertsCache = useCallback((next: UserAlert[]) => {
    try {
      localStorage.setItem(LOCAL_ALERTS_CACHE, JSON.stringify(next));
    } catch {
      // ignore
    }
  }, []);

  const evaluateAlerts = useCallback((latest: RiverReading | null, currentAlerts: UserAlert[]) => {
    if (!latest || currentAlerts.length === 0) return;
    const now = Date.now();
    for (const alert of currentAlerts) {
      const val = alert.port === 'Puerto Boca' ? latest.alturaBoca : latest.altura;
      if (val === null || !Number.isFinite(val) || val < alert.threshold) continue;
      const last = notifiedIdsRef.current[alert.id] || 0;
      if (now - last < 15 * 60 * 1000) continue;
      notifiedIdsRef.current[alert.id] = now;
      if (alert.soundEnabled) {
        playAlertTone();
      }
      triggerBrowserNotification(
        `Alerta en ${alert.port}: ${formatMeters(val)}`,
        `Se alcanzó tu umbral de ${formatMeters(alert.threshold)}${alert.label ? ` (${alert.label})` : ''}.`,
      );
      break;
    }
  }, []);

  const fetchRiver = useCallback(
    async (isManual = false) => {
      if (isManual) setRefreshing(true);
      try {
        const resp = await fetch('/api/river');
        const json = (await resp.json()) as RiverApiResponse;
        if (json) {
          setRiver(json);
          evaluateAlerts(json.latest, alertsRef.current);
        }
      } catch {
        // Keep last reading visible
      } finally {
        setRiverLoading(false);
        setRefreshing(false);
      }
    },
    [evaluateAlerts],
  );

  const fetchElevationGrid = useCallback(async () => {
    setGridLoading(true);
    setGridError(null);
    try {
      const resp = await fetch('/api/elevation/grid');
      const json = (await resp.json()) as ElevationGridResponse;
      if (!resp.ok || !json.success) {
        throw new Error(json.error || 'No se pudo cargar la topografía.');
      }
      setGrid(json);
    } catch (err) {
      setGridError(err instanceof Error ? err.message : 'Error cargando topografía.');
    } finally {
      setGridLoading(false);
    }
  }, []);

  const fetchAlerts = useCallback(async () => {
    try {
      const resp = await fetch(`/api/alerts?deviceId=${encodeURIComponent(deviceId)}`);
      const json = (await resp.json()) as { success: boolean; alerts?: UserAlert[] };
      if (json.success && Array.isArray(json.alerts)) {
        setAlerts(json.alerts);
        persistAlertsCache(json.alerts);
      }
    } catch {
      // Keep cached alerts
    }
  }, [deviceId, persistAlertsCache]);

  useEffect(() => {
    void fetchRiver(false);
    void fetchElevationGrid();
    void fetchAlerts();

    fetch('/api/detalles')
      .then((r) => r.json())
      .then((json: { success: boolean; data?: FloodMilestone[] }) => {
        if (json.success && Array.isArray(json.data) && json.data.length > 0) {
          setMilestones(json.data);
        }
      })
      .catch(() => {});

    fetch('/api/informaciones')
      .then((r) => r.json())
      .then((json: { success: boolean; data?: CommunityInfoItem[] }) => {
        if (json.success && Array.isArray(json.data)) {
          setInfoItems(json.data);
        }
      })
      .catch(() => {});

    fetch('/api/news')
      .then((r) => r.json())
      .then((json: { success: boolean; items?: NewsItem[] }) => {
        if (json.success && Array.isArray(json.items)) {
          setNews(json.items);
        }
      })
      .catch(() => {})
      .finally(() => setNewsLoading(false));

    fetch('/api/nasa/swot')
      .then((r) => r.json())
      .then((json: SwotResponse) => {
        if (json) setSwot(json);
      })
      .catch(() => {})
      .finally(() => setSwotLoading(false));

    fetch('/api/weather-flood')
      .then((r) => r.json())
      .then((json: WeatherFloodResponse) => {
        if (json) setWeatherFlood(json);
      })
      .catch(() => {})
      .finally(() => setWeatherLoading(false));

    fetch('/api/neighborhoods')
      .then((r) => r.json())
      .then((json: NeighborhoodsResponse) => {
        if (json.success && Array.isArray(json.neighborhoods)) {
          setNeighborhoods(json.neighborhoods);
        }
      })
      .catch(() => {});

    fetch('/api/facilities')
      .then((r) => r.json())
      .then((json: FacilitiesResponse) => {
        if (json.success && Array.isArray(json.facilities)) {
          setFacilities(json.facilities);
        }
      })
      .catch(() => {});
  }, [fetchRiver, fetchElevationGrid, fetchAlerts]);

  useEffect(() => {
    const interval = window.setInterval(() => {
      void fetchRiver(false);
    }, 2 * 60 * 1000);
    return () => window.clearInterval(interval);
  }, [fetchRiver]);

  const latest = river?.latest ?? null;

  const { reachedMilestone, nextMilestone } = useMemo(() => {
    const current = latest?.altura ?? 0;
    let reached: FloodMilestone | null = null;
    let next: FloodMilestone | null = null;
    for (const m of milestones) {
      if (m.altura <= current) reached = m;
      else if (!next) next = m;
    }
    return { reachedMilestone: reached, nextMilestone: next };
  }, [latest, milestones]);

  const scrollToAlerts = () => {
    const el = document.getElementById('alertas');
    if (el) el.scrollIntoView({ behavior: 'smooth' });
  };

  const handleAlertCreated = (alert: UserAlert, _triggeredNow: boolean) => {
    setAlerts((prev) => {
      const next = [alert, ...prev.filter((a) => a.id !== alert.id)];
      persistAlertsCache(next);
      return next;
    });
  };

  const handleAlertDeleted = (id: string) => {
    setAlerts((prev) => {
      const next = prev.filter((a) => a.id !== id);
      persistAlertsCache(next);
      return next;
    });
  };

  return (
    <div className="min-h-screen flex flex-col bg-slate-50 text-slate-900 dark:bg-[#0b1120] dark:text-slate-100">
      {quotaExceeded && (
        <div className="bg-amber-50 border-b border-amber-200 text-amber-900 px-4 py-2.5 text-xs md:text-sm text-center sticky top-0 z-50 shadow-sm">
          <span>
            Google Maps Platform quota reached. If you are the app owner, visit{' '}
            <a
              href="https://developers.google.com/maps/ai/ai-studio?utm_campaign=gmp_mcp_codeassist_v1_aistudio#quota_exceeded_errors"
              target="_blank"
              rel="noopener noreferrer"
              className="underline font-semibold text-amber-950 hover:text-amber-800"
            >
              maps developer site
            </a>{' '}
            for instructions to update your account.
          </span>
        </div>
      )}

      <TopBar activeSection={activeSection} onCreateAlertClick={scrollToAlerts} />

      <main className="flex-1 max-w-7xl w-full mx-auto px-4 sm:px-6 lg:px-8 py-8 sm:py-10 space-y-14 sm:space-y-16">
        {/* PANORAMA EN VIVO */}
        <section id="panorama" className="scroll-mt-20 space-y-6">
          <div className="flex flex-col sm:flex-row sm:items-end justify-between gap-4">
            <div className="space-y-1.5 max-w-2xl">
              <h1 className="text-3xl sm:text-4xl font-bold tracking-tight text-slate-900 dark:text-white [text-wrap:balance]">
                Altura actual y simulación en Gualeguaychú
              </h1>
              <p className="text-sm sm:text-base text-slate-600 dark:text-slate-400">
                Lecturas horarias oficiales de Puerto Local y Puerto Boca, mapa satelital de zonas en riesgo y alertas anónimas.
              </p>
            </div>

            <button
              type="button"
              onClick={() => void fetchRiver(true)}
              disabled={refreshing}
              className="inline-flex items-center gap-2 self-start sm:self-auto px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors cursor-pointer whitespace-nowrap shrink-0"
            >
              <RefreshCw className={`w-3.5 h-3.5 ${refreshing ? 'animate-spin' : ''}`} />
              <span>Actualizar</span>
            </button>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-stretch">
            {/* Puerto Local */}
            <div className="lg:col-span-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-6 flex flex-col justify-between gap-5">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="font-semibold text-slate-800 dark:text-slate-200">Puerto Local</span>
                <span className="font-mono tabular-nums">{latest ? `${latest.fecha} · ${latest.hora} hs` : '—'}</span>
              </div>

              <div>
                <div className="flex items-baseline gap-3">
                  <span className="font-mono text-4xl sm:text-5xl font-bold tracking-tight text-slate-900 dark:text-white tabular-nums">
                    {riverLoading && !latest ? '—' : formatMeters(latest?.altura)}
                  </span>
                </div>

                {latest && (
                  <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                    <span className={`inline-flex items-center gap-1.5 font-semibold ${getStatusTextClass(latest.estado)}`}>
                      <span className={`w-2 h-2 rounded-full ${getStatusDotClass(latest.estado)}`} />
                      {getStatusLabel(latest.estado)}
                    </span>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                    <span className="inline-flex items-center gap-1 text-slate-700 dark:text-slate-300 font-mono text-xs tabular-nums">
                      <TrendIcon trend={latest.tendencia} />
                      {latest.tendencia} ({formatDelta(latest.diffLocal)})
                    </span>
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                Alerta {formatMeters(THRESHOLDS.local.alerta)} · Evacuación {formatMeters(THRESHOLDS.local.evacuacion)}
              </div>
            </div>

            {/* Puerto Boca */}
            <div className="lg:col-span-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-6 flex flex-col justify-between gap-5">
              <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                <span className="font-semibold text-slate-800 dark:text-slate-200">Puerto Boca</span>
                <span className="font-mono tabular-nums">{latest ? `${latest.fecha} · ${latest.hora} hs` : '—'}</span>
              </div>

              <div>
                <div className="flex items-baseline gap-3">
                  <span className="font-mono text-4xl sm:text-5xl font-bold tracking-tight text-slate-900 dark:text-white tabular-nums">
                    {riverLoading && !latest ? '—' : formatMeters(latest?.alturaBoca)}
                  </span>
                </div>

                {latest && latest.alturaBoca !== null && (
                  <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm">
                    <span className={`inline-flex items-center gap-1.5 font-semibold ${getStatusTextClass(latest.estadoBoca)}`}>
                      <span className={`w-2 h-2 rounded-full ${getStatusDotClass(latest.estadoBoca)}`} />
                      {getStatusLabel(latest.estadoBoca)}
                    </span>
                    <span aria-hidden="true" className="text-slate-300 dark:text-slate-700">·</span>
                    <span className="inline-flex items-center gap-1 text-slate-700 dark:text-slate-300 font-mono text-xs tabular-nums">
                      <TrendIcon trend={latest.tendenciaBoca} />
                      {latest.tendenciaBoca} ({formatDelta(latest.diffBoca)})
                    </span>
                  </div>
                )}
              </div>

              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
                Alerta {formatMeters(THRESHOLDS.boca.alerta)} · Evacuación {formatMeters(THRESHOLDS.boca.evacuacion)}
              </div>
            </div>

            {/* Referencia de cota e impacto */}
            <div className="lg:col-span-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-6 flex flex-col justify-between gap-4">
              <div className="space-y-2">
                <div className="text-xs font-semibold text-slate-800 dark:text-slate-200">
                  Afecciones registradas para este nivel
                </div>

                {reachedMilestone ? (
                  <div className="space-y-1.5">
                    <div className="font-mono text-lg font-bold text-slate-900 dark:text-white tabular-nums">
                      Cota {formatMeters(reachedMilestone.altura)}
                    </div>
                    <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
                      {reachedMilestone.evento}.
                    </p>
                  </div>
                ) : (
                  <p className="text-sm text-slate-600 dark:text-slate-400 leading-relaxed">
                    Sin anegamientos significativos registrados para la altura actual.
                  </p>
                )}
              </div>

              <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                {nextMilestone ? (
                  <span className="truncate">
                    Próxima referencia: <span className="font-mono tabular-nums font-medium text-slate-700 dark:text-slate-300">{formatMeters(nextMilestone.altura)}</span> ({nextMilestone.year || 'umbral'})
                  </span>
                ) : (
                  <span>Nivel por encima del récord histórico</span>
                )}
                <a
                  href="#mapa"
                  className="text-sky-700 dark:text-sky-400 font-medium hover:underline whitespace-nowrap shrink-0"
                >
                  Simular en mapa
                </a>
              </div>
            </div>
          </div>

          {river && !river.success && (
            <p className="text-xs text-amber-700 dark:text-amber-400">
              {river.error || 'No se pudo obtener la última medición oficial en este momento.'}
            </p>
          )}

          <WeatherFloodCard data={weatherFlood} loading={weatherLoading} />
        </section>

        {/* MAPA SATELITAL Y SIMULACIÓN TOPOGRÁFICA */}
        <FloodMap
          currentHeight={latest?.altura ?? null}
          grid={grid}
          gridLoading={gridLoading}
          gridError={gridError}
          onRetryGrid={() => void fetchElevationGrid()}
          quotaExceeded={quotaExceeded}
          riverReadings={river?.readings ?? []}
          neighborhoods={neighborhoods}
          facilities={facilities}
        />

        {/* EVOLUCIÓN HISTÓRICA */}
        <RiverChart
          readings={river?.readings ?? []}
          isDark={isDark}
          loading={riverLoading}
          historyStart={river?.historyStart}
          historyEnd={river?.historyEnd}
          totalCount={river?.totalCount}
        />

        {/* CONTEXTO REGIONAL NASA SWOT (RÍO URUGUAY) */}
        <NasaSwotCard data={swot} loading={swotLoading} />

        {/* ALERTAS ANÓNIMAS */}
        <AlertsPanel
          alerts={alerts}
          latest={latest}
          deviceId={deviceId}
          onCreated={handleAlertCreated}
          onDeleted={handleAlertDeleted}
        />

        {/* COMUNICADOS Y ASISTENCIA (solo si la planilla pública tiene filas) */}
        {infoItems.length > 0 && (
          <section className="space-y-4">
            <div className="border-b border-slate-200 dark:border-slate-800 pb-3">
              <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-white">
                Información y asistencia ciudadana
              </h2>
            </div>
            <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
              {infoItems.map((item, idx) => (
                <div
                  key={`${item.novedad}-${idx}`}
                  className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-5 space-y-2.5"
                >
                  <div className="flex flex-wrap items-center gap-x-2 text-xs text-slate-500 dark:text-slate-400">
                    {item.tipo && <span className="font-medium text-slate-700 dark:text-slate-300">{item.tipo}</span>}
                    {item.tipo && item.entidad && <span aria-hidden="true">·</span>}
                    {item.entidad && <span>{item.entidad}</span>}
                  </div>
                  {item.novedad && (
                    <h3 className="text-sm font-semibold text-slate-900 dark:text-white">{item.novedad}</h3>
                  )}
                  {item.masInformacion && (
                    <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed">{item.masInformacion}</p>
                  )}
                  <div className="flex flex-wrap gap-3 pt-2 text-xs font-medium">
                    {item.celular && (
                      <a
                        href={`tel:${item.celular.replace(/\s+/g, '')}`}
                        className="text-sky-700 dark:text-sky-400 hover:underline"
                      >
                        Tel. {item.celular}
                      </a>
                    )}
                    {item.enlace && (
                      <a
                        href={item.enlace}
                        target="_blank"
                        rel="noopener noreferrer"
                        className="inline-flex items-center gap-1 text-slate-700 dark:text-slate-300 hover:underline"
                      >
                        <span>Enlace</span>
                        <ExternalLink className="w-3 h-3" />
                      </a>
                    )}
                  </div>
                </div>
              ))}
            </div>
          </section>
        )}

        {/* NOTICIAS LOCALES */}
        <NewsSection items={news} loading={newsLoading} />
      </main>

      {/* PIE DE PÁGINA CON EMERGENCIAS Y TEMA */}
      <footer className="border-t border-slate-200 dark:border-slate-800 bg-white dark:bg-[#0b1120] mt-16">
        <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-10 space-y-8">
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-xs font-semibold text-slate-800 dark:text-slate-200">
              <Phone className="w-3.5 h-3.5 text-slate-500" />
              <span>Teléfonos útiles y emergencias 24 hs · Gualeguaychú</span>
            </div>
            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-6 gap-2.5">
              {EMERGENCY_NUMBERS.map((item) => (
                <a
                  key={item.number}
                  href={`tel:${item.number}`}
                  className="rounded-lg border border-slate-200 dark:border-slate-800 px-3 py-2.5 hover:bg-slate-50 dark:hover:bg-slate-900 transition-colors flex flex-col"
                >
                  <span className="font-mono text-base font-bold text-slate-900 dark:text-white tabular-nums">
                    {item.number}
                  </span>
                  <span className="text-xs text-slate-600 dark:text-slate-400">{item.label}</span>
                </a>
              ))}
            </div>
          </div>

          <div className="pt-6 border-t border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-4 text-xs text-slate-500 dark:text-slate-400">
            <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
              <span>Gualeguaychú, Entre Ríos</span>
              <span aria-hidden="true">·</span>
              <a
                href={OFFICIAL_RIVER_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-slate-900 dark:hover:text-white hover:underline"
              >
                Fuente oficial
              </a>
              <span aria-hidden="true">·</span>
              <a
                href={GOOGLE_SHEET_URL}
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-slate-900 dark:hover:text-white hover:underline"
              >
                Base de datos
              </a>
              <span aria-hidden="true">·</span>
              <a
                href="https://cloud.google.com/maps-platform/terms"
                target="_blank"
                rel="noopener noreferrer"
                className="hover:text-slate-900 dark:hover:text-white hover:underline"
              >
                Términos de Google Maps
              </a>
            </div>

            <div className="inline-flex items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 self-start sm:self-auto">
              <button
                type="button"
                onClick={() => setTheme('light')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md cursor-pointer transition-colors ${
                  theme === 'light'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs font-medium'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
                aria-label="Modo claro"
              >
                <Sun className="w-3.5 h-3.5" />
                <span>Claro</span>
              </button>
              <button
                type="button"
                onClick={() => setTheme('dark')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md cursor-pointer transition-colors ${
                  theme === 'dark'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs font-medium'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
                aria-label="Modo oscuro"
              >
                <Moon className="w-3.5 h-3.5" />
                <span>Oscuro</span>
              </button>
              <button
                type="button"
                onClick={() => setTheme('system')}
                className={`inline-flex items-center gap-1 px-2.5 py-1 rounded-md cursor-pointer transition-colors ${
                  theme === 'system'
                    ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs font-medium'
                    : 'text-slate-600 dark:text-slate-400'
                }`}
                aria-label="Tema del sistema"
              >
                <Laptop className="w-3.5 h-3.5" />
                <span>Sistema</span>
              </button>
            </div>
          </div>
        </div>
      </footer>
    </div>
  );
}
