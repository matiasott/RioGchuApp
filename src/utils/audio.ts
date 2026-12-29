import type { RiverStatus } from '../shared/types';

const DEVICE_ID_KEY = 'ggy_anonymous_device_id';

export function getOrCreateDeviceId(): string {
  try {
    const existing = localStorage.getItem(DEVICE_ID_KEY);
    if (existing && /^[a-zA-Z0-9_-]{8,80}$/.test(existing)) {
      return existing;
    }
    const generated =
      typeof crypto !== 'undefined' && typeof crypto.randomUUID === 'function'
        ? `dev_${crypto.randomUUID().replace(/-/g, '')}`
        : `dev_${Date.now()}_${Math.random().toString(36).slice(2, 12)}`;
    localStorage.setItem(DEVICE_ID_KEY, generated);
    return generated;
  } catch {
    return `dev_session_${Date.now()}`;
  }
}

export function formatMeters(value: number | null | undefined, digits = 2): string {
  if (value === null || value === undefined || !Number.isFinite(value)) return '—';
  return `${value.toFixed(digits).replace('.', ',')} m`;
}

export function formatDelta(value: number): string {
  if (!Number.isFinite(value) || Math.abs(value) < 0.005) return '0,00 m';
  const sign = value > 0 ? '+' : '−';
  return `${sign}${Math.abs(value).toFixed(2).replace('.', ',')} m`;
}

export function getStatusLabel(status: RiverStatus): string {
  if (status === 'evacuacion') return 'Evacuación';
  if (status === 'alerta') return 'Alerta';
  return 'Normal';
}

export function getStatusTextClass(status: RiverStatus): string {
  if (status === 'evacuacion') return 'text-red-700 dark:text-red-400';
  if (status === 'alerta') return 'text-amber-700 dark:text-amber-400';
  return 'text-emerald-700 dark:text-emerald-400';
}

export function getStatusDotClass(status: RiverStatus): string {
  if (status === 'evacuacion') return 'bg-red-600 dark:bg-red-400';
  if (status === 'alerta') return 'bg-amber-600 dark:bg-amber-400';
  return 'bg-emerald-600 dark:bg-emerald-400';
}

let audioCtx: AudioContext | null = null;

export function playAlertTone(): void {
  try {
    const AudioCtor =
      window.AudioContext ||
      (window as Window & { webkitAudioContext?: typeof AudioContext }).webkitAudioContext;
    if (!AudioCtor) return;
    if (!audioCtx) audioCtx = new AudioCtor();
    if (audioCtx.state === 'suspended') {
      void audioCtx.resume();
    }

    const t0 = audioCtx.currentTime;
    const notes = [
      { freq: 880, start: 0.04, duration: 0.16 },
      { freq: 1174.66, start: 0.24, duration: 0.24 },
      { freq: 880, start: 0.56, duration: 0.16 },
      { freq: 1174.66, start: 0.76, duration: 0.3 },
    ];

    for (const note of notes) {
      const osc = audioCtx.createOscillator();
      const gain = audioCtx.createGain();
      osc.type = 'sine';
      osc.frequency.setValueAtTime(note.freq, t0 + note.start);
      gain.gain.setValueAtTime(0.001, t0 + note.start);
      gain.gain.exponentialRampToValueAtTime(0.28, t0 + note.start + 0.025);
      gain.gain.exponentialRampToValueAtTime(0.001, t0 + note.start + note.duration);
      osc.connect(gain);
      gain.connect(audioCtx.destination);
      osc.start(t0 + note.start);
      osc.stop(t0 + note.start + note.duration + 0.04);
    }

    if (typeof navigator !== 'undefined' && 'vibrate' in navigator) {
      navigator.vibrate([180, 90, 180]);
    }
  } catch {
    // Ignore autoplay blocks gracefully
  }
}

export function triggerBrowserNotification(title: string, body: string): void {
  if (typeof window === 'undefined' || !('Notification' in window)) return;
  if (Notification.permission !== 'granted') return;
  try {
    new Notification(title, {
      body,
      tag: 'rio-gualeguaychu-alert',
    });
  } catch {
    // Ignore unsupported environments
  }
}
