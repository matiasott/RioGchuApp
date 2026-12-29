import { useEffect, useState } from 'react';
import { Bell, BellRing, Trash2, Volume2 } from 'lucide-react';
import type { RiverPort, RiverReading, UserAlert } from '../shared/types';
import { formatMeters, playAlertTone } from '../utils/audio';

interface AlertsPanelProps {
  alerts: UserAlert[];
  latest: RiverReading | null;
  deviceId: string;
  onCreated: (alert: UserAlert, triggeredNow: boolean) => void;
  onDeleted: (id: string) => void;
}

const QUICK_THRESHOLDS: Array<{ value: number; note: string }> = [
  { value: 2.9, note: 'Alerta Boca' },
  { value: 3.15, note: 'Evac. Boca' },
  { value: 3.5, note: 'Alerta Local' },
  { value: 3.8, note: 'Evac. Local' },
  { value: 4.2, note: 'Ref. 2023' },
];

export function AlertsPanel({ alerts, latest, deviceId, onCreated, onDeleted }: AlertsPanelProps) {
  const [port, setPort] = useState<RiverPort>('Puerto Local');
  const [threshold, setThreshold] = useState('3.50');
  const [label, setLabel] = useState('');
  const [email, setEmail] = useState('');
  const [soundEnabled, setSoundEnabled] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'error'; text: string } | null>(null);
  const [permission, setPermission] = useState<NotificationPermission | 'unsupported'>(() => {
    if (typeof window === 'undefined' || !('Notification' in window)) return 'unsupported';
    return Notification.permission;
  });

  useEffect(() => {
    if (typeof window !== 'undefined' && 'Notification' in window) {
      setPermission(Notification.permission);
    }
  }, []);

  const requestNotifications = async () => {
    if (typeof window === 'undefined' || !('Notification' in window)) return;
    const result = await Notification.requestPermission();
    setPermission(result);
    if (result === 'granted') {
      playAlertTone();
    }
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const num = Number.parseFloat(threshold.replace(',', '.'));
    if (!Number.isFinite(num) || num < 0.5 || num > 10) {
      setFeedback({ kind: 'error', text: 'Ingresá una altura válida entre 0,50 m y 10,00 m.' });
      return;
    }

    setSubmitting(true);
    try {
      const resp = await fetch('/api/alerts', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          deviceId,
          port,
          threshold: num,
          label: label.trim(),
          email: email.trim(),
          soundEnabled,
        }),
      });
      const json = (await resp.json()) as {
        success: boolean;
        alert?: UserAlert;
        triggeredNow?: boolean;
        currentHeight?: number | null;
        error?: string;
      };
      if (!resp.ok || !json.success || !json.alert) {
        throw new Error(json.error || 'No se pudo guardar la alerta.');
      }

      onCreated(json.alert, Boolean(json.triggeredNow));
      if (soundEnabled) playAlertTone();

      setFeedback({
        kind: 'ok',
        text: json.triggeredNow
          ? `Alerta creada y activada: ${port} ya está en ${formatMeters(json.currentHeight)}.`
          : `Alerta guardada para ${port} a partir de ${formatMeters(num)}.`,
      });
      setLabel('');
    } catch (err) {
      setFeedback({
        kind: 'error',
        text: err instanceof Error ? err.message : 'Error guardando la alerta.',
      });
    } finally {
      setSubmitting(false);
    }
  };

  const handleDelete = async (id: string) => {
    setFeedback(null);
    try {
      await fetch(`/api/alerts/${encodeURIComponent(id)}?deviceId=${encodeURIComponent(deviceId)}`, {
        method: 'DELETE',
      });
    } catch {
      // Remove locally anyway so UI stays responsive
    }
    onDeleted(id);
  };

  return (
    <section id="alertas" className="scroll-mt-20 space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-white">
            Alertas anónimas
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Creá avisos por altura sin registrarte. Se vinculan únicamente a este navegador con aviso visual, sonoro y notificación.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={() => playAlertTone()}
            className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 cursor-pointer whitespace-nowrap shrink-0"
          >
            <Volume2 className="w-4 h-4" />
            <span>Probar sonido</span>
          </button>

          {permission !== 'unsupported' && permission !== 'granted' && (
            <button
              type="button"
              onClick={requestNotifications}
              className="inline-flex items-center gap-2 px-3 py-2 rounded-lg border border-sky-300 dark:border-sky-800 bg-sky-50 dark:bg-sky-950/60 text-xs font-medium text-sky-800 dark:text-sky-300 hover:bg-sky-100 dark:hover:bg-sky-900/60 cursor-pointer whitespace-nowrap shrink-0"
            >
              <BellRing className="w-4 h-4" />
              <span>Activar notificaciones</span>
            </button>
          )}
        </div>
      </div>

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <form
          onSubmit={handleSubmit}
          className="lg:col-span-5 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-5 space-y-4"
        >
          <div className="space-y-2">
            <span className="text-xs font-medium text-slate-700 dark:text-slate-300">Puerto de referencia</span>
            <div className="grid grid-cols-2 gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
              {(['Puerto Local', 'Puerto Boca'] as const).map((p) => (
                <button
                  key={p}
                  type="button"
                  onClick={() => setPort(p)}
                  className={`py-2 px-3 rounded-md text-xs font-medium transition-colors cursor-pointer whitespace-nowrap ${
                    port === p
                      ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                      : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
                  }`}
                >
                  {p}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-2">
            <label htmlFor="alert-threshold" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Avisar cuando alcance o supere (metros)
            </label>
            <input
              id="alert-threshold"
              type="number"
              step="0.01"
              min="0.50"
              max="10.00"
              value={threshold}
              onChange={(e) => setThreshold(e.target.value)}
              required
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white font-mono text-sm tabular-nums focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
            <div className="flex flex-wrap gap-1.5">
              {QUICK_THRESHOLDS.map((item) => (
                <button
                  key={item.value}
                  type="button"
                  onClick={() => setThreshold(item.value.toFixed(2))}
                  title={item.note}
                  className="px-2 py-1 rounded-md border border-slate-200 dark:border-slate-800 text-[11px] font-mono text-slate-700 dark:text-slate-300 hover:border-sky-400 tabular-nums cursor-pointer"
                >
                  {formatMeters(item.value)}
                </button>
              ))}
            </div>
          </div>

          <div className="space-y-1.5">
            <label htmlFor="alert-label" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Referencia corta (opcional)
            </label>
            <input
              id="alert-label"
              type="text"
              maxLength={60}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              placeholder="Ej: Casa, Camino de la Península, Embarcación"
              className="w-full px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>

          <div className="space-y-1.5">
            <label htmlFor="alert-email" className="block text-xs font-medium text-slate-700 dark:text-slate-300">
              Correo electrónico (opcional)
            </label>
            <input
              id="alert-email"
              type="email"
              value={email}
              onChange={(e) => setEmail(e.target.value)}
              placeholder="Solo si deseás vincular envío por correo"
              className="w-full px-3.5 py-2 rounded-lg border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-slate-900 dark:text-white text-sm focus:outline-none focus:ring-2 focus:ring-sky-500"
            />
          </div>

          <label className="flex items-center justify-between gap-3 text-sm cursor-pointer">
            <span className="text-slate-700 dark:text-slate-300">Reproducir sonido al superarse</span>
            <input
              type="checkbox"
              checked={soundEnabled}
              onChange={(e) => setSoundEnabled(e.target.checked)}
              className="w-4 h-4 accent-sky-700 dark:accent-sky-400 cursor-pointer"
            />
          </label>

          {feedback && (
            <p
              className={`text-xs leading-relaxed ${
                feedback.kind === 'error'
                  ? 'text-red-700 dark:text-red-400'
                  : 'text-emerald-700 dark:text-emerald-400'
              }`}
            >
              {feedback.text}
            </p>
          )}

          <button
            type="submit"
            disabled={submitting}
            className="w-full inline-flex items-center justify-center gap-2 py-2.5 px-4 rounded-lg bg-sky-700 hover:bg-sky-800 dark:bg-sky-500 dark:hover:bg-sky-400 disabled:opacity-60 text-white dark:text-slate-950 text-sm font-semibold transition-colors cursor-pointer"
          >
            <Bell className="w-4 h-4" />
            <span>{submitting ? 'Guardando...' : 'Guardar alerta'}</span>
          </button>
        </form>

        <div className="lg:col-span-7 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 overflow-hidden">
          <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Tus alertas activas
            </h3>
            <span className="text-xs font-mono text-slate-500 dark:text-slate-400 tabular-nums">
              {alerts.length} {alerts.length === 1 ? 'alerta' : 'alertas'}
            </span>
          </div>

          {alerts.length === 0 ? (
            <div className="px-5 py-12 text-center space-y-1.5">
              <p className="text-sm font-medium text-slate-800 dark:text-slate-200">
                No tenés alertas configuradas todavía
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400 max-w-sm mx-auto">
                Elegí un puerto y una altura en el formulario para recibir un aviso automático cuando el río la alcance.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-slate-200 dark:divide-slate-800">
              {alerts.map((alert) => {
                const liveVal =
                  alert.port === 'Puerto Boca'
                    ? latest?.alturaBoca ?? null
                    : latest?.altura ?? null;
                const triggered = liveVal !== null && liveVal >= alert.threshold;

                return (
                  <li
                    key={alert.id}
                    className="px-5 py-4 flex items-center justify-between gap-4 hover:bg-slate-50 dark:hover:bg-slate-800/40 transition-colors"
                  >
                    <div className="min-w-0 space-y-1">
                      <div className="flex flex-wrap items-baseline gap-x-2.5 gap-y-0.5">
                        <span className="font-mono text-lg font-bold text-slate-900 dark:text-white tabular-nums">
                          {formatMeters(alert.threshold)}
                        </span>
                        <span className="text-sm font-medium text-slate-700 dark:text-slate-300">
                          {alert.port}
                        </span>
                        {alert.label && (
                          <>
                            <span aria-hidden="true" className="text-slate-400">·</span>
                            <span className="text-sm text-slate-600 dark:text-slate-400 truncate">
                              {alert.label}
                            </span>
                          </>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-x-2 gap-y-0.5 text-xs text-slate-500 dark:text-slate-400">
                        <span
                          className={
                            triggered
                              ? 'font-semibold text-red-700 dark:text-red-400'
                              : 'text-emerald-700 dark:text-emerald-400 font-medium'
                          }
                        >
                          {triggered
                            ? `Superada (actual ${formatMeters(liveVal)})`
                            : `En seguimiento (actual ${formatMeters(liveVal)})`}
                        </span>
                        {alert.email && (
                          <>
                            <span aria-hidden="true">·</span>
                            <span>{alert.email}</span>
                          </>
                        )}
                        <span aria-hidden="true">·</span>
                        <span>{alert.soundEnabled ? 'Con sonido' : 'Silenciosa'}</span>
                      </div>
                    </div>

                    <button
                      type="button"
                      onClick={() => handleDelete(alert.id)}
                      className="p-2 rounded-lg text-slate-500 hover:text-red-700 dark:hover:text-red-400 hover:bg-red-50 dark:hover:bg-red-950/40 transition-colors cursor-pointer shrink-0"
                      title="Eliminar alerta"
                      aria-label={`Eliminar alerta de ${alert.threshold} metros`}
                    >
                      <Trash2 className="w-4 h-4" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </div>
    </section>
  );
}
