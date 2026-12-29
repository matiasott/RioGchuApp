import dotenv from 'dotenv';
import express from 'express';
import fs from 'node:fs';
import path from 'node:path';
import crypto from 'node:crypto';
import zlib from 'node:zlib';
import { createServer as createViteServer } from 'vite';
import {
  MAP_BOUNDS,
  OFFICIAL_MILESTONES,
  OFFICIAL_RIVER_URL,
  PUERTO_LOCAL_ZERO_IGM_M,
  THRESHOLDS,
} from './src/shared/constants.ts';
import type {
  CommunityInfoItem,
  ContourLine,
  ContoursResponse,
  CriticalFacility,
  ElevationGridResponse,
  ElevationPointResponse,
  FacilitiesResponse,
  FloodDischargePoint,
  FloodHistoryResponse,
  FloodMilestone,
  HistoricalFloodEvent,
  NasaWaterPass,
  NasaWaterPassesResponse,
  NasaWaterSensor,
  NeighborhoodSummary,
  NeighborhoodsResponse,
  NewsItem,
  RiverApiResponse,
  RiverPort,
  RiverReading,
  RiverStatus,
  RiverTrend,
  SwotObservation,
  SwotReachSummary,
  SwotResponse,
  UserAlert,
  WeatherFloodResponse,
} from './src/shared/types.ts';

dotenv.config();

const PORT = Number(process.env.PORT || 3000);
const DATA_DIR = path.resolve(process.cwd(), 'data');
const ALERTS_FILE = path.join(DATA_DIR, 'alerts.json');
const ELEVATION_CACHE_FILE = path.join(DATA_DIR, 'elevation-cache-v2.json');
const FLOOD_HISTORY_CACHE_FILE = path.join(DATA_DIR, 'flood-history-cache.json');
const CONTOURS_CACHE_FILE = path.join(DATA_DIR, 'contours-cache-v1.json');
const NASA_SWOT_CACHE_FILE = path.join(DATA_DIR, 'nasa-swot-cache-v1.json');
const NASA_WATER_PASSES_CACHE_FILE = path.join(DATA_DIR, 'nasa-water-passes-v1.json');
const BARRIOS_CACHE_FILE = path.join(DATA_DIR, 'barrios-cache-v1.json');
const FACILITIES_CACHE_FILE = path.join(DATA_DIR, 'facilities-cache-v1.json');
const MUNICIPAL_GEOSERVER_WFS = 'https://geo.gualeguaychu.gov.ar/geoserver/gis/ows';
const NASA_DSWX_SERVICES: Record<NasaWaterSensor, string> = {
  s1: 'https://gis.earthdata.nasa.gov/portal/rest/services/C2949811996-POCLOUD/OPERA_L3_DSWX-S1_V1_B01_WTR/ImageServer',
  hls: 'https://gis.earthdata.nasa.gov/portal/rest/services/C2617126679-POCLOUD/OPERA_L3_DSWX-HLS_V1_B01_WTR/ImageServer',
};
const NASA_TILE_ID = 'T21HUD';
const NASA_HYDROCRON_URL = 'https://soto.podaac.earthdatacloud.nasa.gov/hydrocron/v1/timeseries';
const SWOT_URUGUAY_REACHES = [
  {
    reachId: '64181100011',
    label: 'Río Uruguay · tramo inferior (cerca de Fray Bentos)',
    shortLabel: 'Tramo inferior',
    lat: -32.91,
    lng: -58.11,
  },
  {
    reachId: '64181100021',
    label: 'Río Uruguay · tramo medio',
    shortLabel: 'Tramo medio',
    lat: -32.8,
    lng: -58.15,
  },
  {
    reachId: '64181100031',
    label: 'Río Uruguay · aguas arriba (Concepción del Uruguay)',
    shortLabel: 'Aguas arriba',
    lat: -32.69,
    lng: -58.18,
  },
] as const;
const GRID_ROWS = 160;
const GRID_COLS = 160;

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

function safeWriteJson(filePath: string, payload: unknown): void {
  ensureDataDir();
  const tmpPath = `${filePath}.${crypto.randomBytes(6).toString('hex')}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(payload, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

function cleanText(input: string): string {
  if (!input) return '';
  return String(input)
    .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/gi, '$1')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;|&apos;/gi, "'")
    .replace(/&amp;/gi, '&')
    .replace(/<br\s*\/?>/gi, ' ')
    .replace(/<\/p>/gi, ' ')
    .replace(/<[^>]*>/g, '')
    .replace(/&nbsp;/gi, ' ')
    .replace(/&[^;\s]+;/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function safeHttpUrl(raw: string): string {
  const trimmed = String(raw || '').trim();
  if (!trimmed) return '';
  const candidate = /^https?:\/\//i.test(trimmed) ? trimmed : `https://${trimmed}`;
  try {
    const parsed = new URL(candidate);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') {
      return parsed.toString();
    }
  } catch {
    return '';
  }
  return '';
}

function getStatus(height: number, port: 'local' | 'boca'): RiverStatus {
  const t = THRESHOLDS[port];
  if (height >= t.evacuacion) return 'evacuacion';
  if (height >= t.alerta) return 'alerta';
  return 'normal';
}

function getTrend(curr: number, prev: number | null): { trend: RiverTrend; diff: number } {
  if (prev === null || Number.isNaN(prev)) {
    return { trend: 'Estacionario', diff: 0 };
  }
  const diff = Math.round((curr - prev) * 100) / 100;
  if (diff > 0.005) return { trend: 'Crece', diff };
  if (diff < -0.005) return { trend: 'Baja', diff };
  return { trend: 'Estacionario', diff: 0 };
}

function extractJsArray<T>(html: string, varName: string): T[] | null {
  const regex = new RegExp(`var\\s+${varName}\\s*=\\s*(\\[[^;]*?\\])\\s*;`, 'm');
  const match = html.match(regex);
  if (!match) return null;
  try {
    return JSON.parse(match[1]) as T[];
  } catch {
    return null;
  }
}

const BD_RIO_CSV_PATH = path.resolve(process.cwd(), 'public/assets/aistudio/BD_RIO__c76b58e3');

interface RawRiverSample {
  fecha: string;
  hora: string;
  label: string;
  timestamp: number; // Unix seconds
  altura: number;
  alturaBoca: number | null;
  priority: number; // 1 = BD_RIO, 2 = Google Sheets, 3 = live official
}

function pad2(n: number): string {
  return String(n).padStart(2, '0');
}

function formatArgentinaFromUnix(unixSec: number): { fecha: string; hora: string; label: string } {
  // Argentina (Gualeguaychú) es UTC-3 sin horario de verano.
  const shifted = new Date((unixSec - 3 * 3600) * 1000);
  const dd = pad2(shifted.getUTCDate());
  const mm = pad2(shifted.getUTCMonth() + 1);
  const yyyy = shifted.getUTCFullYear();
  const hh = pad2(shifted.getUTCHours());
  const min = pad2(shifted.getUTCMinutes());
  const fecha = `${dd}/${mm}/${yyyy}`;
  const hora = `${hh}:${min}`;
  return { fecha, hora, label: `${fecha} ${hora} hs` };
}

function parseArgentinaDateTimeToUnix(fechaRaw: string, horaRaw: string): number | null {
  const fMatch = String(fechaRaw || '').trim().match(/^(\d{1,2})\/(\d{1,2})\/(\d{4})$/);
  const hMatch = String(horaRaw || '').trim().match(/^(\d{1,2}):(\d{2})(?::(\d{2}))?$/);
  if (!fMatch || !hMatch) return null;
  const day = Number(fMatch[1]);
  const month = Number(fMatch[2]);
  const year = Number(fMatch[3]);
  const hour = Number(hMatch[1]);
  const minute = Number(hMatch[2]);
  const second = Number(hMatch[3] || 0);
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59) return null;
  return Math.floor(Date.UTC(year, month - 1, day, hour + 3, minute, second) / 1000);
}

function parseLocalizedNumber(raw: string | undefined): number | null {
  if (raw === undefined || raw === null) return null;
  const cleaned = String(raw).trim().replace(/^"+|"+$/g, '').replace(/\s+/g, '').replace(',', '.');
  if (!cleaned) return null;
  const num = Number.parseFloat(cleaned);
  if (!Number.isFinite(num) || num < -2 || num > 15) return null;
  return Math.round(num * 100) / 100;
}

function parseCsvLine(line: string): string[] {
  const out: string[] = [];
  let current = '';
  let inQuotes = false;
  for (let i = 0; i < line.length; i++) {
    const ch = line[i];
    if (ch === '"') {
      if (inQuotes && line[i + 1] === '"') {
        current += '"';
        i++;
      } else {
        inQuotes = !inQuotes;
      }
    } else if (ch === ',' && !inQuotes) {
      out.push(current.trim());
      current = '';
    } else {
      current += ch;
    }
  }
  out.push(current.trim());
  return out;
}

function parseRioCsvRows(rows: string[][], priority: number): RawRiverSample[] {
  const samples: RawRiverSample[] = [];
  for (const cols of rows) {
    if (cols.length < 3) continue;
    const timestamp = parseArgentinaDateTimeToUnix(cols[0], cols[1]);
    const altura = parseLocalizedNumber(cols[2]);
    if (timestamp === null || altura === null) continue;
    const alturaBoca = parseLocalizedNumber(cols[3]);
    const formatted = formatArgentinaFromUnix(timestamp);
    samples.push({
      fecha: formatted.fecha,
      hora: formatted.hora,
      label: formatted.label,
      timestamp,
      altura,
      alturaBoca,
      priority,
    });
  }
  return samples;
}

function buildRiverReadingsFromSamples(allSamples: RawRiverSample[]): RiverReading[] {
  // Unificar por hora UTC exacta para evitar duplicados entre BD_RIO, Sheets y el feed horario oficial.
  const byHour = new Map<number, RawRiverSample>();
  for (const sample of allSamples) {
    const hourKey = Math.floor(sample.timestamp / 3600);
    const existing = byHour.get(hourKey);
    if (!existing) {
      byHour.set(hourKey, sample);
      continue;
    }
    const shouldReplace =
      sample.priority > existing.priority ||
      (sample.priority === existing.priority && sample.timestamp >= existing.timestamp);
    if (shouldReplace) {
      byHour.set(hourKey, {
        ...sample,
        alturaBoca: sample.alturaBoca !== null ? sample.alturaBoca : existing.alturaBoca,
      });
    } else if (existing.alturaBoca === null && sample.alturaBoca !== null) {
      byHour.set(hourKey, {
        ...existing,
        alturaBoca: sample.alturaBoca,
      });
    }
  }

  const ordered = Array.from(byHour.values()).sort((a, b) => a.timestamp - b.timestamp);
  const readings: RiverReading[] = [];

  for (let i = 0; i < ordered.length; i++) {
    const curr = ordered[i];
    const prev = i > 0 ? ordered[i - 1] : null;
    const localTrend = getTrend(curr.altura, prev ? prev.altura : null);
    const bocaTrend =
      curr.alturaBoca !== null
        ? getTrend(curr.alturaBoca, prev && prev.alturaBoca !== null ? prev.alturaBoca : null)
        : { trend: 'Estacionario' as RiverTrend, diff: 0 };

    readings.push({
      fecha: curr.fecha,
      hora: curr.hora,
      label: curr.label,
      timestamp: curr.timestamp,
      altura: curr.altura,
      alturaBoca: curr.alturaBoca,
      diffLocal: localTrend.diff,
      diffBoca: bocaTrend.diff,
      tendencia: localTrend.trend,
      tendenciaBoca: bocaTrend.trend,
      estado: getStatus(curr.altura, 'local'),
      estadoBoca: curr.alturaBoca !== null ? getStatus(curr.alturaBoca, 'boca') : 'normal',
    });
  }

  return readings;
}

// =============================================================================
// CACHE & FETCH: GOOGLE SHEETS CSV / BD_RIO HISTÓRICO
// =============================================================================

let bundledRioCache: RawRiverSample[] | null = null;

function loadBundledRioSamples(): RawRiverSample[] {
  if (bundledRioCache !== null) return bundledRioCache;
  try {
    if (!fs.existsSync(BD_RIO_CSV_PATH)) {
      bundledRioCache = [];
      return bundledRioCache;
    }
    const raw = fs.readFileSync(BD_RIO_CSV_PATH, 'utf8');
    const lines = raw.split(/\r\n|\r|\n/).filter((l) => l.trim().length > 0);
    if (lines.length <= 1) {
      bundledRioCache = [];
      return bundledRioCache;
    }
    const rows = lines.slice(1).map(parseCsvLine);
    bundledRioCache = parseRioCsvRows(rows, 1);
    return bundledRioCache;
  } catch (err) {
    console.warn('No se pudo leer BD_RIO local:', err instanceof Error ? err.message : err);
    bundledRioCache = [];
    return bundledRioCache;
  }
}

async function fetchPublicSheetCsv(sheetName: 'RIO' | 'DETALLES' | 'INFORMACIONES'): Promise<string[][] | null> {
  const sheetId = process.env.GOOGLE_SHEET_ID || '1M3DBx_YGhm5VLLB_wxVr6mY_TEWgL_P0LGW5bWFAAW0';
  if (!/^[a-zA-Z0-9_-]+$/.test(sheetId)) return null;
  const url = `https://docs.google.com/spreadsheets/d/${sheetId}/gviz/tq?tqx=out:csv&sheet=${encodeURIComponent(sheetName)}`;
  try {
    const resp = await fetch(url, {
      signal: AbortSignal.timeout(6000),
      redirect: 'follow',
    });
    if (!resp.ok) return null;
    const contentType = resp.headers.get('content-type') || '';
    if (!contentType.includes('text/csv') && !contentType.includes('text/plain')) {
      return null;
    }
    const text = await resp.text();
    if (text.trimStart().startsWith('<')) return null; // login HTML
    const lines = text.split(/\r\n|\r|\n/).filter((l) => l.trim().length > 0);
    return lines.slice(1).map(parseCsvLine);
  } catch {
    return null;
  }
}

// =============================================================================
// CACHE & FETCH: RÍO GUALEGUAYCHÚ (HISTÓRICO + EN VIVO)
// =============================================================================

let riverCache: { data: RiverApiResponse; expiresAt: number } | null = null;

async function fetchLiveMunicipalSamples(): Promise<RawRiverSample[]> {
  try {
    const resp = await fetch(OFFICIAL_RIVER_URL, {
      signal: AbortSignal.timeout(10000),
      headers: {
        'User-Agent': 'RioGualeguaychuMonitor/2.0',
        Accept: 'text/html,application/xhtml+xml',
      },
    });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);

    const html = await resp.text();
    const labels = extractJsArray<string>(html, 'labelsAmbosPuertos') || extractJsArray<string>(html, 'labelsPuertoLocal') || [];
    const localData = extractJsArray<number>(html, 'dataPuertoLocalAmbos') || extractJsArray<number>(html, 'dataPuertoLocal') || [];
    const bocaData = extractJsArray<number>(html, 'dataPuertoBocaAmbos') || extractJsArray<number>(html, 'dataPuertoBoca') || [];
    const timestamps = extractJsArray<number>(html, 'timestampsAmbosPuertos') || extractJsArray<number>(html, 'timestampsPuertoLocal') || [];

    const len = Math.min(labels.length, localData.length);
    const samples: RawRiverSample[] = [];
    for (let i = 0; i < len; i++) {
      const altura = Number(localData[i]);
      const ts = Number(timestamps[i]);
      if (!Number.isFinite(altura) || !Number.isFinite(ts) || ts <= 0) continue;
      const rawBoca = i < bocaData.length ? Number(bocaData[i]) : Number.NaN;
      const alturaBoca = Number.isFinite(rawBoca) ? Math.round(rawBoca * 100) / 100 : null;
      const formatted = formatArgentinaFromUnix(ts);
      samples.push({
        fecha: formatted.fecha,
        hora: formatted.hora,
        label: formatted.label,
        timestamp: ts,
        altura: Math.round(altura * 100) / 100,
        alturaBoca,
        priority: 3,
      });
    }
    return samples;
  } catch (err) {
    console.warn('No se pudo obtener datos de gualeguaychu.gov.ar:', err instanceof Error ? err.message : err);
    return [];
  }
}

async function fetchRiverReadings(): Promise<RiverApiResponse> {
  const now = Date.now();
  if (riverCache && now < riverCache.expiresAt) {
    return riverCache.data;
  }

  const [sheetRows, liveSamples] = await Promise.all([
    fetchPublicSheetCsv('RIO'),
    fetchLiveMunicipalSamples(),
  ]);

  const sheetSamples = sheetRows ? parseRioCsvRows(sheetRows, 2) : [];
  const bundledSamples = loadBundledRioSamples();

  const hasSheet = sheetSamples.length > 0;
  const hasBundled = bundledSamples.length > 0;
  const hasLive = liveSamples.length > 0;

  // Base histórica: Google Sheets público si está compartido; si no, BD_RIO adjunto.
  const combined: RawRiverSample[] = [
    ...(hasBundled ? bundledSamples : []),
    ...(hasSheet ? sheetSamples : []),
    ...(hasLive ? liveSamples : []),
  ];

  const readings = buildRiverReadingsFromSamples(combined);

  if (readings.length > 0) {
    let source: RiverApiResponse['source'] = 'gualeguaychu.gov.ar';
    if (hasSheet && hasLive) source = 'google-sheets+live';
    else if (hasSheet) source = 'google-sheets';
    else if (hasBundled && hasLive) source = 'bd-rio+live';
    else if (hasBundled) source = 'bd-rio';

    const payload: RiverApiResponse = {
      success: true,
      source,
      updatedAt: new Date().toISOString(),
      historyStart: readings[0].fecha,
      historyEnd: readings[readings.length - 1].fecha,
      totalCount: readings.length,
      latest: readings[readings.length - 1] || null,
      readings,
    };
    riverCache = { data: payload, expiresAt: now + 2 * 60 * 1000 };
    return payload;
  }

  if (riverCache) {
    return { ...riverCache.data, source: 'cache' };
  }

  return {
    success: false,
    source: 'gualeguaychu.gov.ar',
    updatedAt: new Date().toISOString(),
    latest: null,
    readings: [],
    error: 'No se pudo conectar temporalmente con la estación oficial.',
  };
}

// =============================================================================
// CACHE & FETCH: NOTICIAS LOCALES (GOOGLE NEWS RSS - ÚLTIMAS 72 HS)
// =============================================================================

let newsCache: { data: NewsItem[]; updatedAt: string; expiresAt: number } | null = null;

async function fetchLocalNews(): Promise<{ items: NewsItem[]; updatedAt: string }> {
  const now = Date.now();
  if (newsCache && now < newsCache.expiresAt) {
    return { items: newsCache.data, updatedAt: newsCache.updatedAt };
  }

  try {
    const query = '("Río Gualeguaychú" OR ("Gualeguaychú" AND ("río" OR "cota" OR "crecida" OR "inundación" OR "evacuados"))) when:3d';
    const url = `https://news.google.com/rss/search?q=${encodeURIComponent(query)}&hl=es-419&gl=AR&ceid=AR:es-419`;
    const resp = await fetch(url, {
      signal: AbortSignal.timeout(8000),
      headers: { 'User-Agent': 'RioGualeguaychuMonitor/2.0' },
    });

    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const xml = await resp.text();
    const matches = xml.match(/<item>[\s\S]*?<\/item>/gi) || [];
    const items: NewsItem[] = [];

    for (let i = 0; i < matches.length; i++) {
      const itemXml = matches[i];
      const titleM = itemXml.match(/<title>([\s\S]*?)<\/title>/i);
      const linkM = itemXml.match(/<link>([\s\S]*?)<\/link>/i);
      const pubDateM = itemXml.match(/<pubDate>([\s\S]*?)<\/pubDate>/i);
      const descM = itemXml.match(/<description>([\s\S]*?)<\/description>/i);
      const sourceM = itemXml.match(/<source[^>]*>([\s\S]*?)<\/source>/i);

      const rawTitle = titleM ? cleanText(titleM[1]) : '';
      const rawLink = linkM ? safeHttpUrl(cleanText(linkM[1])) : '';
      const pubDateStr = pubDateM ? cleanText(pubDateM[1]) : '';
      let desc = descM ? cleanText(descM[1]) : '';
      const rssSource = sourceM ? cleanText(sourceM[1]) : '';

      if (!rawTitle || !rawLink || !pubDateStr) continue;
      const itemDate = new Date(pubDateStr);
      if (Number.isNaN(itemDate.getTime())) continue;

      const hoursAgo = Math.floor((now - itemDate.getTime()) / (1000 * 60 * 60));
      if (hoursAgo < 0 || hoursAgo > 72) continue;

      // Separar fuente al final del título si Google News la agrega ("... - El Día Online")
      let title = rawTitle;
      let source = rssSource || 'Medio Local';
      const dashIdx = rawTitle.lastIndexOf(' - ');
      if (dashIdx > 20) {
        const trailing = rawTitle.slice(dashIdx + 3).trim();
        if (!rssSource && trailing.length < 40) source = trailing;
        title = rawTitle.slice(0, dashIdx).trim();
      }

      if (rawLink.includes('maximaonline') || source.includes('Máxima')) source = 'Máxima Online';
      else if (rawLink.includes('r2820') || source.includes('R2820')) source = 'R2820';
      else if (rawLink.includes('eldiaonline') || source.includes('El Día')) source = 'El Día Online';
      else if (rawLink.includes('ahora') || source.includes('Ahora')) source = 'Ahora ElDía';
      else if (rawLink.includes('diarioelargentino') || source.includes('Argentino')) source = 'El Argentino';

      if (!desc || desc.length < 18 || desc.toLowerCase().includes(title.toLowerCase().slice(0, 20))) {
        desc = 'Cobertura periodística reciente sobre la situación del Río Gualeguaychú.';
      }

      const lower = `${title} ${desc}`.toLowerCase();
      let tag: NewsItem['tag'] = 'Río y Cota';
      if (lower.includes('evacua') || lower.includes('inundac') || lower.includes('anegam')) {
        tag = 'Inundación';
      } else if (lower.includes('solidar') || lower.includes('donac') || lower.includes('ayuda')) {
        tag = 'Ayuda Solidaria';
      } else if (lower.includes('defensa civil') || lower.includes('alerta') || lower.includes('prefectura') || lower.includes('comité')) {
        tag = 'Defensa Civil';
      }

      const displayDate =
        hoursAgo < 1
          ? 'Hace minutos'
          : hoursAgo < 24
            ? `Hace ${hoursAgo} h`
            : hoursAgo < 48
              ? 'Ayer'
              : `Hace ${Math.floor(hoursAgo / 24)} días`;

      items.push({
        id: `news-${i}-${itemDate.getTime()}`,
        title,
        link: rawLink,
        source,
        pubDate: itemDate.toISOString(),
        displayDate,
        hoursAgo,
        description: desc,
        tag,
      });
    }

    items.sort((a, b) => new Date(b.pubDate).getTime() - new Date(a.pubDate).getTime());
    const updatedAt = new Date().toISOString();
    newsCache = { data: items.slice(0, 18), updatedAt, expiresAt: now + 10 * 60 * 1000 };
    return { items: newsCache.data, updatedAt };
  } catch (err) {
    console.warn('No se pudieron obtener noticias RSS:', err instanceof Error ? err.message : err);
    return { items: newsCache?.data || [], updatedAt: newsCache?.updatedAt || new Date().toISOString() };
  }
}

// =============================================================================
// TOPOGRAFÍA REAL: TESSADEM API (SI HAY CLAVE) + OPEN-METEO / OPEN-ELEVATION
// =============================================================================

let elevationGridCache: ElevationGridResponse | null = null;
let elevationFetchPromise: Promise<ElevationGridResponse> | null = null;

function loadElevationCacheFromDisk(): ElevationGridResponse | null {
  try {
    if (!fs.existsSync(ELEVATION_CACHE_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(ELEVATION_CACHE_FILE, 'utf8')) as ElevationGridResponse;
    if (
      raw &&
      raw.success &&
      raw.rows === GRID_ROWS &&
      raw.cols === GRID_COLS &&
      Array.isArray(raw.elevations) &&
      raw.elevations.length === GRID_ROWS * GRID_COLS
    ) {
      const age = Date.now() - new Date(raw.fetchedAt).getTime();
      if (age < 7 * 24 * 60 * 60 * 1000) {
        return { ...raw, cached: true };
      }
    }
  } catch {
    return null;
  }
  return null;
}

function summarizeGrid(
  source: ElevationGridResponse['source'],
  elevations: number[],
  calibration?: ElevationGridResponse['calibration'],
): ElevationGridResponse {
  let minElevation = Number.POSITIVE_INFINITY;
  let maxElevation = Number.NEGATIVE_INFINITY;
  for (const val of elevations) {
    if (val < minElevation) minElevation = val;
    if (val > maxElevation) maxElevation = val;
  }
  if (!Number.isFinite(minElevation)) minElevation = 0;
  if (!Number.isFinite(maxElevation)) maxElevation = 10;

  return {
    success: true,
    source,
    bounds: { ...MAP_BOUNDS },
    rows: GRID_ROWS,
    cols: GRID_COLS,
    elevations,
    minElevation: Math.round(minElevation * 100) / 100,
    maxElevation: Math.round(maxElevation * 100) / 100,
    fetchedAt: new Date().toISOString(),
    cached: false,
    calibration,
  };
}

async function fetchElevationGridFromTessaDem(apiKey: string): Promise<ElevationGridResponse | null> {
  try {
    const locations = `${MAP_BOUNDS.south},${MAP_BOUNDS.west}|${MAP_BOUNDS.north},${MAP_BOUNDS.east}`;
    const url = `https://tessadem.com/api/elevation?mode=area&locations=${encodeURIComponent(locations)}&rows=${GRID_ROWS}&columns=${GRID_COLS}&unit=meters&format=json&key=${encodeURIComponent(apiKey)}`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!resp.ok) return null;
    const json = (await resp.json()) as { results?: number[][] | Array<{ elevation: number }> };
    const flat: number[] = [];

    if (Array.isArray(json.results)) {
      if (Array.isArray(json.results[0])) {
        // TessaDEM area mode returns 2D array (rows north->south or south->north)
        const matrix = json.results as number[][];
        for (let r = matrix.length - 1; r >= 0; r--) {
          for (let c = 0; c < matrix[r].length; c++) {
            const v = Number(matrix[r][c]);
            flat.push(Number.isFinite(v) ? Math.round(v * 100) / 100 : 0);
          }
        }
      } else {
        for (const item of json.results as Array<{ elevation: number }>) {
          const v = Number(item.elevation);
          flat.push(Number.isFinite(v) ? Math.round(v * 100) / 100 : 0);
        }
      }
    }

    if (flat.length === GRID_ROWS * GRID_COLS) {
      return summarizeGrid('tessadem', flat);
    }
  } catch (err) {
    console.warn('Error consultando TessaDEM API:', err instanceof Error ? err.message : err);
  }
  return null;
}

function paethPredictor(a: number, b: number, c: number): number {
  const p = a + b - c;
  const pa = Math.abs(p - a);
  const pb = Math.abs(p - b);
  const pc = Math.abs(p - c);
  if (pa <= pb && pa <= pc) return a;
  if (pb <= pc) return b;
  return c;
}

function decodePngRgb(buf: Buffer): { width: number; height: number; channels: number; data: Uint8Array } {
  const sig = buf.subarray(0, 8);
  if (
    sig[0] !== 137 || sig[1] !== 80 || sig[2] !== 78 || sig[3] !== 71 ||
    sig[4] !== 13 || sig[5] !== 10 || sig[6] !== 26 || sig[7] !== 10
  ) {
    throw new Error('Firma PNG inválida');
  }

  let offset = 8;
  let width = 0;
  let height = 0;
  let bitDepth = 0;
  let colorType = 0;
  const idatChunks: Buffer[] = [];

  while (offset + 8 <= buf.length) {
    const length = buf.readUInt32BE(offset);
    const type = buf.subarray(offset + 4, offset + 8).toString('ascii');
    const chunkData = buf.subarray(offset + 8, offset + 8 + length);
    offset += 12 + length;

    if (type === 'IHDR') {
      width = chunkData.readUInt32BE(0);
      height = chunkData.readUInt32BE(4);
      bitDepth = chunkData[8];
      colorType = chunkData[9];
    } else if (type === 'IDAT') {
      idatChunks.push(chunkData);
    } else if (type === 'IEND') {
      break;
    }
  }

  if (bitDepth !== 8 || (colorType !== 2 && colorType !== 6)) {
    throw new Error(`Formato PNG no soportado (bitDepth=${bitDepth}, colorType=${colorType})`);
  }

  const channels = colorType === 6 ? 4 : 3;
  const raw = zlib.inflateSync(Buffer.concat(idatChunks));
  const stride = width * channels;
  const out = new Uint8Array(height * stride);

  let inPos = 0;
  for (let y = 0; y < height; y++) {
    const filter = raw[inPos++];
    const rowStart = y * stride;
    const prevStart = (y - 1) * stride;

    for (let x = 0; x < stride; x++) {
      const byte = raw[inPos++];
      const left = x >= channels ? out[rowStart + x - channels] : 0;
      const up = y > 0 ? out[prevStart + x] : 0;
      const upLeft = y > 0 && x >= channels ? out[prevStart + x - channels] : 0;

      let val = byte;
      if (filter === 1) val = (byte + left) & 0xff;
      else if (filter === 2) val = (byte + up) & 0xff;
      else if (filter === 3) val = (byte + Math.floor((left + up) / 2)) & 0xff;
      else if (filter === 4) val = (byte + paethPredictor(left, up, upLeft)) & 0xff;
      out[rowStart + x] = val;
    }
  }

  return { width, height, channels, data: out };
}

function latLngToTilePixel(lat: number, lng: number, z: number): { tx: number; ty: number; px: number; py: number } {
  const n = 2 ** z;
  const xFloat = ((lng + 180) / 360) * n;
  const rad = (lat * Math.PI) / 180;
  const yFloat = ((1 - Math.log(Math.tan(rad) + 1 / Math.cos(rad)) / Math.PI) / 2) * n;
  const tx = Math.floor(xFloat);
  const ty = Math.floor(yFloat);
  const px = Math.min(255, Math.max(0, Math.floor((xFloat - tx) * 256)));
  const py = Math.min(255, Math.max(0, Math.floor((yFloat - ty) * 256)));
  return { tx, ty, px, py };
}

async function fetchElevationGridFromTerrarium(): Promise<ElevationGridResponse | null> {
  try {
    const z = 12;
    const nw = latLngToTilePixel(MAP_BOUNDS.north, MAP_BOUNDS.west, z);
    const se = latLngToTilePixel(MAP_BOUNDS.south, MAP_BOUNDS.east, z);

    const tileCoords: Array<{ tx: number; ty: number }> = [];
    for (let ty = nw.ty; ty <= se.ty; ty++) {
      for (let tx = nw.tx; tx <= se.tx; tx++) {
        tileCoords.push({ tx, ty });
      }
    }

    const tileImages: Record<string, { width: number; height: number; channels: number; data: Uint8Array }> = {};
    await Promise.all(
      tileCoords.map(async ({ tx, ty }) => {
        const url = `https://s3.amazonaws.com/elevation-tiles-prod/terrarium/${z}/${tx}/${ty}.png`;
        const resp = await fetch(url, { signal: AbortSignal.timeout(12000) });
        if (!resp.ok) throw new Error(`Terrarium HTTP ${resp.status}`);
        const arrayBuf = await resp.arrayBuffer();
        tileImages[`${tx}_${ty}`] = decodePngRgb(Buffer.from(arrayBuf));
      }),
    );

    const elevations: number[] = [];
    for (let r = 0; r < GRID_ROWS; r++) {
      const lat = MAP_BOUNDS.south + ((MAP_BOUNDS.north - MAP_BOUNDS.south) * r) / (GRID_ROWS - 1);
      for (let c = 0; c < GRID_COLS; c++) {
        const lng = MAP_BOUNDS.west + ((MAP_BOUNDS.east - MAP_BOUNDS.west) * c) / (GRID_COLS - 1);
        const { tx, ty, px, py } = latLngToTilePixel(lat, lng, z);
        const img = tileImages[`${tx}_${ty}`];
        if (!img) {
          elevations.push(0);
          continue;
        }
        const idx = (py * img.width + px) * img.channels;
        const rr = img.data[idx];
        const gg = img.data[idx + 1];
        const bb = img.data[idx + 2];
        const elev = rr * 256 + gg + bb / 256 - 32768;
        const clamped = Number.isFinite(elev) ? Math.max(-5, Math.min(80, elev)) : 0;
        elevations.push(Math.round(clamped * 100) / 100);
      }
    }

    return summarizeGrid('mapzen-terrarium', elevations);
  } catch (err) {
    console.warn('Error decodificando Mapzen Terrarium DEM:', err instanceof Error ? err.message : err);
    return null;
  }
}

interface GeoJsonFeature {
  properties?: Record<string, unknown>;
  geometry?: {
    type?: string;
    coordinates?: unknown;
  };
}

function solveLaplaceGrid(
  seed: Float32Array,
  fixed: Uint8Array,
  iterations: number,
): Float32Array {
  const val = new Float32Array(seed);
  for (let it = 0; it < iterations; it++) {
    const omega = it < 30 ? 1.0 : 1.65;
    for (let r = 0; r < GRID_ROWS; r++) {
      const rowOff = r * GRID_COLS;
      for (let c = 0; c < GRID_COLS; c++) {
        const i = rowOff + c;
        if (fixed[i]) continue;
        let s = 0;
        let n = 0;
        if (r > 0) {
          s += val[i - GRID_COLS];
          n++;
        }
        if (r < GRID_ROWS - 1) {
          s += val[i + GRID_COLS];
          n++;
        }
        if (c > 0) {
          s += val[i - 1];
          n++;
        }
        if (c < GRID_COLS - 1) {
          s += val[i + 1];
          n++;
        }
        if (n > 0) {
          val[i] = val[i] + omega * (s / n - val[i]);
        }
      }
    }
  }
  return val;
}

function sampleFloatGrid(vals: Float32Array, lat: number, lng: number): number {
  const { south, west, north, east } = MAP_BOUNDS;
  const u = Math.max(0, Math.min(1, (lng - west) / (east - west)));
  const v = Math.max(0, Math.min(1, (lat - south) / (north - south)));
  const x = u * (GRID_COLS - 1);
  const y = v * (GRID_ROWS - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(GRID_COLS - 1, x0 + 1);
  const y1 = Math.min(GRID_ROWS - 1, y0 + 1);
  const tx = x - x0;
  const ty = y - y0;
  const a = vals[y0 * GRID_COLS + x0] * (1 - tx) + vals[y0 * GRID_COLS + x1] * tx;
  const b = vals[y1 * GRID_COLS + x0] * (1 - tx) + vals[y1 * GRID_COLS + x1] * tx;
  return a * (1 - ty) + b * ty;
}

async function fetchElevationGridFromMunicipalGeoServer(): Promise<ElevationGridResponse | null> {
  try {
    const bbox = `${MAP_BOUNDS.west},${MAP_BOUNDS.south},${MAP_BOUNDS.east},${MAP_BOUNDS.north},EPSG:4326`;
    const curvasUrl = `${MUNICIPAL_GEOSERVER_WFS}?service=WFS&version=1.0.0&request=GetFeature&typeName=gis:curvas_nivel&outputFormat=application/json&srsName=EPSG:4326&BBOX=${encodeURIComponent(bbox)}`;
    const igmUrl = `${MUNICIPAL_GEOSERVER_WFS}?service=WFS&version=1.0.0&request=GetFeature&typeName=gis:puntos_igm&outputFormat=application/json&srsName=EPSG:4326`;

    const [curvasResp, igmResp, terrariumSeed] = await Promise.all([
      fetch(curvasUrl, { signal: AbortSignal.timeout(25000) }),
      fetch(igmUrl, { signal: AbortSignal.timeout(15000) }),
      fetchElevationGridFromTerrarium(),
    ]);

    if (!curvasResp.ok || !igmResp.ok) {
      throw new Error(`GeoServer HTTP ${curvasResp.status}/${igmResp.status}`);
    }

    const curvasJson = (await curvasResp.json()) as { features?: GeoJsonFeature[] };
    const igmJson = (await igmResp.json()) as { features?: GeoJsonFeature[] };
    const curvasFeatures = Array.isArray(curvasJson.features) ? curvasJson.features : [];
    const igmFeatures = Array.isArray(igmJson.features) ? igmJson.features : [];
    if (curvasFeatures.length < 100) {
      throw new Error('Pocas curvas de nivel devueltas por GeoServer.');
    }

    const { south, west, north, east } = MAP_BOUNDS;
    const total = GRID_ROWS * GRID_COLS;
    const contourSum = new Float64Array(total);
    const contourCnt = new Uint32Array(total);

    const addVertex = (
      sumArr: Float64Array,
      cntArr: Uint32Array,
      lat: number,
      lng: number,
      z: number,
      weight: number,
    ) => {
      if (lat < south || lat > north || lng < west || lng > east) return;
      const c = Math.max(0, Math.min(GRID_COLS - 1, Math.round(((lng - west) / (east - west)) * (GRID_COLS - 1))));
      const r = Math.max(0, Math.min(GRID_ROWS - 1, Math.round(((lat - south) / (north - south)) * (GRID_ROWS - 1))));
      const i = r * GRID_COLS + c;
      sumArr[i] += z * weight;
      cntArr[i] += weight;
    };

    for (const feature of curvasFeatures) {
      const zRaw = Number(feature.properties?.cota ?? feature.properties?.z);
      if (!Number.isFinite(zRaw) || zRaw < -2 || zRaw > 60) continue;
      const lines = feature.geometry?.coordinates;
      if (!Array.isArray(lines)) continue;
      for (const line of lines) {
        if (!Array.isArray(line)) continue;
        for (const pt of line) {
          if (!Array.isArray(pt) || pt.length < 2) continue;
          addVertex(contourSum, contourCnt, Number(pt[1]), Number(pt[0]), zRaw, 1);
        }
      }
    }

    // Semilla inicial: DEM Terrarium donde no hay curvas (especialmente franja sur hacia Puerto Boca)
    const baseSeed = new Float32Array(total);
    for (let i = 0; i < total; i++) {
      baseSeed[i] = terrariumSeed ? terrariumSeed.elevations[i] : 4.0;
    }

    const contourFixed = new Uint8Array(total);
    const contourSeed = new Float32Array(baseSeed);
    for (let i = 0; i < total; i++) {
      if (contourCnt[i] > 0) {
        contourFixed[i] = 1;
        contourSeed[i] = contourSum[i] / contourCnt[i];
      }
    }

    // Fijar borde sur extremo (hacia desembocadura) con Terrarium para continuidad física con el Río Uruguay
    for (let c = 0; c < GRID_COLS; c++) {
      if (!contourFixed[c] && terrariumSeed) {
        contourFixed[c] = 1;
        contourSeed[c] = Math.max(-1, Math.min(12, terrariumSeed.elevations[c]));
      }
    }

    // Validación cruzada independiente: curvas de nivel SOLAS vs mojones IGM al nivel del suelo (cota - altura)
    const contourOnlyGrid = solveLaplaceGrid(contourSeed, contourFixed, 220);

    const combinedSum = new Float64Array(contourSum);
    const combinedCnt = new Uint32Array(contourCnt);
    const errs: number[] = [];
    let benchmarkCount = 0;

    for (const feature of igmFeatures) {
      const coords = feature.geometry?.coordinates;
      const firstPt = Array.isArray(coords) && Array.isArray(coords[0]) ? coords[0] : null;
      const cota = Number(feature.properties?.cota);
      const alturaMojon = Number(feature.properties?.altura);
      if (!firstPt || !Number.isFinite(cota) || cota < -2 || cota > 80) continue;

      const lng = Number(firstPt[0]);
      const lat = Number(firstPt[1]);
      if (lat < south || lat > north || lng < west || lng > east) continue;

      // Restar la altura del pilar del mojón (cuando es válida) para obtener la cota real del suelo
      const h = Number.isFinite(alturaMojon) && alturaMojon >= 0 && alturaMojon <= 3 ? alturaMojon : 0;
      const groundIgm = cota - h;

      errs.push(sampleFloatGrid(contourOnlyGrid, lat, lng) - groundIgm);
      addVertex(combinedSum, combinedCnt, lat, lng, groundIgm, 100);
      benchmarkCount++;
    }

    // Grilla final: curvas oficiales + mojones IGM al suelo + interpolación armónica suave
    const finalFixed = new Uint8Array(contourFixed);
    const finalSeed = new Float32Array(contourOnlyGrid);
    for (let i = 0; i < total; i++) {
      if (combinedCnt[i] > contourCnt[i]) {
        finalFixed[i] = 1;
        finalSeed[i] = combinedSum[i] / combinedCnt[i];
      }
    }
    const finalVals = solveLaplaceGrid(finalSeed, finalFixed, 120);

    const elevations: number[] = new Array(total);
    for (let i = 0; i < total; i++) {
      elevations[i] = Math.round(finalVals[i] * 100) / 100;
    }

    let medianErrorM: number | null = null;
    let maeM: number | null = null;
    if (errs.length > 0) {
      const sorted = [...errs].sort((a, b) => a - b);
      medianErrorM = Math.round(sorted[Math.floor(sorted.length / 2)] * 100) / 100;
      maeM = Math.round((errs.reduce((s, x) => s + Math.abs(x), 0) / errs.length) * 100) / 100;
    }

    return summarizeGrid('municipal-ign', elevations, {
      datumOffsetM: PUERTO_LOCAL_ZERO_IGM_M,
      contourCount: curvasFeatures.length,
      benchmarkCount,
      medianErrorM,
      maeM,
    });
  } catch (err) {
    console.warn('Error generando grilla oficial municipal IGN:', err instanceof Error ? err.message : err);
    return null;
  }
}

async function getElevationGrid(): Promise<ElevationGridResponse> {
  if (elevationGridCache) return { ...elevationGridCache, cached: true };

  const fromDisk = loadElevationCacheFromDisk();
  if (fromDisk) {
    elevationGridCache = fromDisk;
    return fromDisk;
  }

  if (!elevationFetchPromise) {
    elevationFetchPromise = (async () => {
      // Prioridad 1: Curvas de nivel oficiales y mojones IGN de la Municipalidad de Gualeguaychú (sin ruido de edificios/árboles)
      let result: ElevationGridResponse | null = await fetchElevationGridFromMunicipalGeoServer();

      // Prioridad 2: TessaDEM si hay clave configurada
      if (!result) {
        const tessaKey = process.env.TESSADEM_API_KEY?.trim();
        if (tessaKey) {
          result = await fetchElevationGridFromTessaDem(tessaKey);
        }
      }

      // Prioridad 3: Mapzen Terrarium DEM (~30 m) como respaldo
      if (!result) {
        result = await fetchElevationGridFromTerrarium();
      }

      if (result) {
        elevationGridCache = result;
        safeWriteJson(ELEVATION_CACHE_FILE, result);
        return result;
      }

      throw new Error('No se pudieron obtener datos topográficos en este momento.');
    })().finally(() => {
      elevationFetchPromise = null;
    });
  }

  return elevationFetchPromise;
}

// =============================================================================
// LÍNEAS HISTÓRICAS OFICIALES DE INUNDACIÓN (GEO.GUALEGUAYCHU.GOV.AR)
// =============================================================================

let floodHistoryCache: { data: FloodHistoryResponse; expiresAt: number } | null = null;

function loadFloodHistoryFromDisk(): FloodHistoryResponse | null {
  try {
    if (!fs.existsSync(FLOOD_HISTORY_CACHE_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(FLOOD_HISTORY_CACHE_FILE, 'utf8')) as FloodHistoryResponse;
    if (raw && raw.success && Array.isArray(raw.events) && raw.events.length > 0) {
      const age = Date.now() - new Date(raw.updatedAt).getTime();
      if (age < 7 * 24 * 60 * 60 * 1000) {
        return { ...raw, source: 'cache' };
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function fetchFloodHistory(): Promise<FloodHistoryResponse> {
  const now = Date.now();
  if (floodHistoryCache && now < floodHistoryCache.expiresAt) {
    return floodHistoryCache.data;
  }

  const fromDisk = loadFloodHistoryFromDisk();
  if (fromDisk) {
    floodHistoryCache = { data: fromDisk, expiresAt: now + 6 * 60 * 60 * 1000 };
    return fromDisk;
  }

  try {
    const url = `${MUNICIPAL_GEOSERVER_WFS}?service=WFS&version=1.0.0&request=GetFeature&typeName=gis:inundacion&outputFormat=application/json&srsName=EPSG:4326`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(15000) });
    if (!resp.ok) throw new Error(`HTTP ${resp.status}`);
    const json = (await resp.json()) as { features?: GeoJsonFeature[] };
    const features = Array.isArray(json.features) ? json.features : [];

    const byYear = new Map<number, { cota: number; lines: Array<Array<[number, number]>> }>();
    for (const f of features) {
      const year = Number(f.properties?.['año']);
      const cota = Number(f.properties?.cota);
      if (!Number.isFinite(year) || !Number.isFinite(cota)) continue;
      const multi = f.geometry?.coordinates;
      if (!Array.isArray(multi)) continue;

      if (!byYear.has(year)) {
        byYear.set(year, { cota, lines: [] });
      }
      const entry = byYear.get(year)!;
      for (const rawLine of multi) {
        if (!Array.isArray(rawLine) || rawLine.length < 2) continue;
        const pts: Array<[number, number]> = [];
        for (const p of rawLine) {
          if (!Array.isArray(p) || p.length < 2) continue;
          const lng = Number(p[0]);
          const lat = Number(p[1]);
          if (Number.isFinite(lat) && Number.isFinite(lng)) {
            pts.push([Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6]);
          }
        }
        if (pts.length >= 2) entry.lines.push(pts);
      }
    }

    const events: HistoricalFloodEvent[] = Array.from(byYear.entries())
      .map(([year, v]) => ({
        year,
        cota: Math.round(v.cota * 100) / 100,
        label: `${year} · ${v.cota.toFixed(2).replace('.', ',')} m`,
        lines: v.lines,
      }))
      .sort((a, b) => b.year - a.year);

    const payload: FloodHistoryResponse = {
      success: true,
      source: 'geo.gualeguaychu.gov.ar',
      updatedAt: new Date().toISOString(),
      events,
    };
    safeWriteJson(FLOOD_HISTORY_CACHE_FILE, payload);
    floodHistoryCache = { data: payload, expiresAt: now + 6 * 60 * 60 * 1000 };
    return payload;
  } catch (err) {
    console.warn('No se pudieron obtener líneas históricas de inundación:', err instanceof Error ? err.message : err);
    return {
      success: false,
      source: 'geo.gualeguaychu.gov.ar',
      updatedAt: new Date().toISOString(),
      events: [],
      error: 'No se pudieron cargar las líneas históricas municipales.',
    };
  }
}

// =============================================================================
// CURVAS DE NIVEL VECTORIALES OFICIALES (GEO.GUALEGUAYCHU.GOV.AR)
// =============================================================================

let contoursCache: { data: ContoursResponse; expiresAt: number } | null = null;
let contoursFetchPromise: Promise<ContoursResponse> | null = null;

function douglasPeucker(pts: Array<[number, number]>, epsDeg: number): Array<[number, number]> {
  if (pts.length <= 2) return pts;
  const epsSq = epsDeg * epsDeg;
  const keep = new Uint8Array(pts.length);
  keep[0] = 1;
  keep[pts.length - 1] = 1;
  const stack: Array<[number, number]> = [[0, pts.length - 1]];

  while (stack.length > 0) {
    const [a, b] = stack.pop()!;
    let maxD = -1;
    let idx = -1;
    const ax = pts[a][0];
    const ay = pts[a][1];
    const bx = pts[b][0];
    const by = pts[b][1];
    const dx = bx - ax;
    const dy = by - ay;
    const lenSq = dx * dx + dy * dy;

    for (let i = a + 1; i < b; i++) {
      const px = pts[i][0];
      const py = pts[i][1];
      let d: number;
      if (lenSq === 0) {
        d = (px - ax) * (px - ax) + (py - ay) * (py - ay);
      } else {
        const t = Math.max(0, Math.min(1, ((px - ax) * dx + (py - ay) * dy) / lenSq));
        const projX = ax + t * dx;
        const projY = ay + t * dy;
        d = (px - projX) * (px - projX) + (py - projY) * (py - projY);
      }
      if (d > maxD) {
        maxD = d;
        idx = i;
      }
    }

    if (maxD > epsSq && idx !== -1) {
      keep[idx] = 1;
      stack.push([a, idx], [idx, b]);
    }
  }

  const out: Array<[number, number]> = [];
  for (let i = 0; i < pts.length; i++) {
    if (keep[i]) out.push(pts[i]);
  }
  return out;
}

function loadContoursFromDisk(): ContoursResponse | null {
  try {
    if (!fs.existsSync(CONTOURS_CACHE_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(CONTOURS_CACHE_FILE, 'utf8')) as ContoursResponse;
    if (raw && raw.success && Array.isArray(raw.contours) && raw.contours.length > 0) {
      const age = Date.now() - new Date(raw.updatedAt).getTime();
      if (age < 14 * 24 * 60 * 60 * 1000) {
        return { ...raw, source: 'cache' };
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function fetchContours(): Promise<ContoursResponse> {
  const now = Date.now();
  if (contoursCache && now < contoursCache.expiresAt) {
    return contoursCache.data;
  }

  const fromDisk = loadContoursFromDisk();
  if (fromDisk) {
    contoursCache = { data: fromDisk, expiresAt: now + 6 * 60 * 60 * 1000 };
    return fromDisk;
  }

  if (!contoursFetchPromise) {
    contoursFetchPromise = (async () => {
      try {
        const bbox = `${MAP_BOUNDS.west},${MAP_BOUNDS.south},${MAP_BOUNDS.east},${MAP_BOUNDS.north},EPSG:4326`;
        const url = `${MUNICIPAL_GEOSERVER_WFS}?service=WFS&version=1.0.0&request=GetFeature&typeName=gis:curvas_nivel&outputFormat=application/json&srsName=EPSG:4326&BBOX=${encodeURIComponent(bbox)}`;
        const resp = await fetch(url, { signal: AbortSignal.timeout(25000) });
        if (!resp.ok) throw new Error(`GeoServer HTTP ${resp.status}`);
        const json = (await resp.json()) as { features?: GeoJsonFeature[] };
        const features = Array.isArray(json.features) ? json.features : [];

        const contours: ContourLine[] = [];
        let pointCount = 0;

        for (const f of features) {
          const zRaw = Number(f.properties?.cota ?? f.properties?.z);
          if (!Number.isFinite(zRaw) || zRaw < -2 || zRaw > 60) continue;
          const z = Math.round(zRaw * 10) / 10;
          const zInt = Math.round(zRaw);
          const descrip = String(f.properties?.descrip || '').toUpperCase();
          const depression = descrip.includes('DEPRESION');
          const major = descrip.includes('MAESTRA') || (zInt % 5 === 0 && !descrip.includes('AUXILIAR'));
          const lines = f.geometry?.coordinates;
          if (!Array.isArray(lines)) continue;

          for (const rawLine of lines) {
            if (!Array.isArray(rawLine) || rawLine.length < 2) continue;
            const rawPts: Array<[number, number]> = [];
            for (const pt of rawLine) {
              if (!Array.isArray(pt) || pt.length < 2) continue;
              const lng = Number(pt[0]);
              const lat = Number(pt[1]);
              if (Number.isFinite(lat) && Number.isFinite(lng)) {
                rawPts.push([lat, lng]);
              }
            }
            if (rawPts.length < 2) continue;
            // Simplificación Douglas-Peucker (~4,5 m) para curvas suaves, continuas y livianas
            const simplified = douglasPeucker(rawPts, 0.000045).map(
              ([lat, lng]): [number, number] => [Math.round(lat * 1e6) / 1e6, Math.round(lng * 1e6) / 1e6],
            );
            if (simplified.length < 2) continue;
            pointCount += simplified.length;
            contours.push({
              z: zInt === Math.round(z) ? zInt : z,
              major,
              ...(depression ? { depression: true } : {}),
              pts: simplified,
            });
          }
        }

        // Ordenar: ordinarias primero, maestras al final para dibujarse nítidamente encima
        contours.sort((a, b) => Number(a.major) - Number(b.major));

        const payload: ContoursResponse = {
          success: true,
          source: 'geo.gualeguaychu.gov.ar',
          updatedAt: new Date().toISOString(),
          count: contours.length,
          pointCount,
          contours,
        };
        safeWriteJson(CONTOURS_CACHE_FILE, payload);
        contoursCache = { data: payload, expiresAt: Date.now() + 6 * 60 * 60 * 1000 };
        return payload;
      } catch (err) {
        console.warn('No se pudieron obtener curvas de nivel vectoriales:', err instanceof Error ? err.message : err);
        return {
          success: false,
          source: 'geo.gualeguaychu.gov.ar',
          updatedAt: new Date().toISOString(),
          count: 0,
          pointCount: 0,
          contours: [],
          error: 'No se pudieron cargar las curvas de nivel oficiales.',
        };
      } finally {
        contoursFetchPromise = null;
      }
    })();
  }

  return contoursFetchPromise;
}

// =============================================================================
// NASA EARTHDATA: OPERA DSWx (AGUA REAL SATELITAL) + SWOT HYDROCRON
// =============================================================================

const CRC32_TABLE = new Uint32Array(256);
for (let i = 0; i < 256; i++) {
  let c = i;
  for (let k = 0; k < 8; k++) {
    c = (c & 1) !== 0 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  }
  CRC32_TABLE[i] = c >>> 0;
}

function crc32(buf: Buffer): number {
  let c = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = CRC32_TABLE[(c ^ buf[i]) & 0xff] ^ (c >>> 8);
  }
  return (c ^ 0xffffffff) >>> 0;
}

function pngChunk(type: string, data: Buffer): Buffer {
  const len = Buffer.alloc(4);
  len.writeUInt32BE(data.length, 0);
  const typeBuf = Buffer.from(type, 'ascii');
  const crcBuf = Buffer.alloc(4);
  crcBuf.writeUInt32BE(crc32(Buffer.concat([typeBuf, data])), 0);
  return Buffer.concat([len, typeBuf, data, crcBuf]);
}

function encodePngRgba(width: number, height: number, rgba: Uint8Array): Buffer {
  const ihdr = Buffer.alloc(13);
  ihdr.writeUInt32BE(width, 0);
  ihdr.writeUInt32BE(height, 4);
  ihdr[8] = 8; // bit depth
  ihdr[9] = 6; // RGBA
  ihdr[10] = 0;
  ihdr[11] = 0;
  ihdr[12] = 0;

  const stride = width * 4;
  const raw = Buffer.alloc(height * (stride + 1));
  for (let y = 0; y < height; y++) {
    const outOff = y * (stride + 1);
    raw[outOff] = 0; // filter None
    Buffer.from(rgba.buffer, rgba.byteOffset + y * stride, stride).copy(raw, outOff + 1);
  }

  const compressed = zlib.deflateSync(raw, { level: 6 });
  const sig = Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]);
  return Buffer.concat([sig, pngChunk('IHDR', ihdr), pngChunk('IDAT', compressed), pngChunk('IEND', Buffer.alloc(0))]);
}

function formatDateEs(isoDate: string): string {
  const m = isoDate.match(/^(\d{4})-(\d{2})-(\d{2})/);
  if (!m) return isoDate;
  return `${m[3]}/${m[2]}/${m[1]}`;
}

interface NasaPassesCacheFile {
  s1?: { data: NasaWaterPassesResponse; expiresAt: number };
  hls?: { data: NasaWaterPassesResponse; expiresAt: number };
}

let nasaPassesCache: NasaPassesCacheFile = {};
const nasaMaskCache = new Map<
  string,
  {
    png: Buffer;
    expiresAt: number;
    stats: {
      openWaterPct: number;
      vegWaterPct: number;
      partialWaterPct: number;
      cloudPct: number;
      coveragePct: number;
    };
  }
>();

function loadNasaPassesCache(): void {
  if (Object.keys(nasaPassesCache).length > 0) return;
  try {
    if (!fs.existsSync(NASA_WATER_PASSES_CACHE_FILE)) return;
    const raw = JSON.parse(fs.readFileSync(NASA_WATER_PASSES_CACHE_FILE, 'utf8')) as NasaPassesCacheFile;
    if (raw && typeof raw === 'object') {
      nasaPassesCache = raw;
    }
  } catch {
    nasaPassesCache = {};
  }
}

async function fetchNasaWaterPasses(sensor: NasaWaterSensor): Promise<NasaWaterPassesResponse> {
  loadNasaPassesCache();
  const now = Date.now();
  const cached = nasaPassesCache[sensor];
  if (cached && now < cached.expiresAt && cached.data.passes.length > 0) {
    return cached.data;
  }

  const base = NASA_DSWX_SERVICES[sensor];
  try {
    const metaResp = await fetch(`${base}?f=json`, { signal: AbortSignal.timeout(10000) });
    if (!metaResp.ok) throw new Error(`NASA ImageServer HTTP ${metaResp.status}`);
    const meta = (await metaResp.json()) as { timeInfo?: { timeExtent?: [number, number] } };
    const maxTs = Number(meta.timeInfo?.timeExtent?.[1] || Date.now());
    const lookbackDays = sensor === 's1' ? 45 : 35;
    const sinceDate = new Date(maxTs - lookbackDays * 86400e3).toISOString().slice(0, 10);

    const where = encodeURIComponent(`tileid='${NASA_TILE_ID}' AND datetime >= DATE '${sinceDate}'`);
    const outFields =
      sensor === 'hls'
        ? 'objectid,datetime,spacecraft_name,tileid,cloud_coverage'
        : 'objectid,datetime,spacecraft_name,tileid';
    const qUrl = `${base}/query?where=${where}&outFields=${outFields}&returnGeometry=false&resultRecordCount=40&f=json`;
    const qResp = await fetch(qUrl, { signal: AbortSignal.timeout(18000) });
    if (!qResp.ok) throw new Error(`NASA query HTTP ${qResp.status}`);
    const qJson = (await qResp.json()) as {
      features?: Array<{
        attributes?: {
          objectid?: number;
          datetime?: number;
          spacecraft_name?: string;
          tileid?: string;
          cloud_coverage?: number;
        };
      }>;
    };

    const byDate = new Map<string, NasaWaterPass>();
    const rawList = (qJson.features || [])
      .map((f) => f.attributes)
      .filter((a): a is NonNullable<typeof a> => Boolean(a && Number.isFinite(a.objectid) && Number.isFinite(a.datetime)))
      .sort((a, b) => (b.datetime || 0) - (a.datetime || 0));

    for (const a of rawList) {
      const dateIso = new Date(a.datetime!).toISOString().slice(0, 10);
      if (byDate.has(dateIso)) continue;
      const cloudVal = Number(a.cloud_coverage);
      byDate.set(dateIso, {
        id: Number(a.objectid),
        sensor,
        dateIso,
        label: formatDateEs(dateIso),
        spacecraft: String(a.spacecraft_name || (sensor === 's1' ? 'Sentinel-1' : 'HLS')),
        tileId: String(a.tileid || NASA_TILE_ID),
        ...(sensor === 'hls' && Number.isFinite(cloudVal) ? { cloudPct: Math.round(cloudVal) } : {}),
      });
      if (byDate.size >= 8) break;
    }

    const passes = Array.from(byDate.values());
    const payload: NasaWaterPassesResponse = {
      success: true,
      sensor,
      updatedAt: new Date().toISOString(),
      passes,
    };

    nasaPassesCache[sensor] = { data: payload, expiresAt: now + 6 * 60 * 60 * 1000 };
    safeWriteJson(NASA_WATER_PASSES_CACHE_FILE, nasaPassesCache);
    return payload;
  } catch (err) {
    console.warn(`Error consultando pasadas NASA OPERA (${sensor}):`, err instanceof Error ? err.message : err);
    if (cached?.data) return cached.data;
    return {
      success: false,
      sensor,
      updatedAt: new Date().toISOString(),
      passes: [],
      error: 'No se pudieron consultar las pasadas satelitales de NASA.',
    };
  }
}

async function fetchNasaWaterMaskPng(sensor: NasaWaterSensor, rasterIdParam: string) {
  const key = `${sensor}:${rasterIdParam}`;
  const now = Date.now();
  const cached = nasaMaskCache.get(key);
  if (cached && now < cached.expiresAt) {
    return cached;
  }

  const base = NASA_DSWX_SERVICES[sensor];
  const bbox = `${MAP_BOUNDS.west},${MAP_BOUNDS.south},${MAP_BOUNDS.east},${MAP_BOUNDS.north}`;
  const size = 384;
  let extra = '';

  if (rasterIdParam === 'latest' || rasterIdParam === 'composite') {
    const passesResp = await fetchNasaWaterPasses(sensor);
    let chosen = passesResp.passes.slice(0, rasterIdParam === 'composite' ? 6 : 1);
    if (sensor === 'hls' && rasterIdParam === 'composite' && chosen.length > 1) {
      // En óptico (HLS), priorizar las escenas más despejadas recientes para no tapar el río con nubes
      chosen = [...chosen].sort((a, b) => (a.cloudPct ?? 100) - (b.cloudPct ?? 100)).slice(0, 4);
    } else if (rasterIdParam === 'composite') {
      chosen = chosen.slice(0, 4);
    }
    if (chosen.length === 0) {
      throw new Error('No hay imágenes recientes disponibles para esa capa.');
    }
    const lockIds = chosen.map((p) => p.id);
    const rule = JSON.stringify({
      mosaicMethod: 'esriMosaicLockRaster',
      lockRasterIds: lockIds,
      mosaicOperation: 'MT_FIRST',
    });
    extra = `&mosaicRule=${encodeURIComponent(rule)}`;
  } else {
    const idNum = Number.parseInt(rasterIdParam, 10);
    if (!Number.isFinite(idNum) || idNum <= 0) {
      throw new Error('Identificador de escena inválido.');
    }
    const rule = JSON.stringify({ mosaicMethod: 'esriMosaicLockRaster', lockRasterIds: [idNum] });
    extra = `&mosaicRule=${encodeURIComponent(rule)}`;
  }

  const url = `${base}/exportImage?bbox=${encodeURIComponent(bbox)}&bboxSR=4326&imageSR=3857&size=${size},${size}&format=png32&transparent=true${extra}&f=image`;
  const resp = await fetch(url, { signal: AbortSignal.timeout(18000) });
  if (!resp.ok) throw new Error(`NASA exportImage HTTP ${resp.status}`);
  const srcBuf = Buffer.from(await resp.arrayBuffer());
  const decoded = decodePngRgb(srcBuf);

  const totalPx = decoded.width * decoded.height;
  const out = new Uint8Array(totalPx * 4);
  let openPx = 0;
  let vegPx = 0;
  let partialPx = 0;
  let cloudPx = 0;
  let validPx = 0;

  for (let i = 0; i < totalPx; i++) {
    const si = i * decoded.channels;
    const r = decoded.data[si];
    const g = decoded.data[si + 1];
    const b = decoded.data[si + 2];
    const a = decoded.channels === 4 ? decoded.data[si + 3] : 255;

    if (a < 20) continue; // Sin cobertura de órbita
    validPx++;

    // Blanco = tierra seca (transparente)
    if (r > 240 && g > 240 && b > 240) continue;

    const di = i * 4;
    if (b > 200 && r < 50 && g < 50) {
      // Agua abierta -> cian nítido que se distingue de la simulación azul
      out[di] = 6;
      out[di + 1] = 182;
      out[di + 2] = 212;
      out[di + 3] = 215;
      openPx++;
    } else if (g > 200 && r < 50 && b < 50) {
      // Vegetación inundada (DSWx-S1) -> verde esmeralda
      out[di] = 16;
      out[di + 1] = 185;
      out[di + 2] = 129;
      out[di + 3] = 215;
      vegPx++;
    } else if (b > 200 && g > 180 && r > 140 && r < 220) {
      // Agua parcial / humedal (DSWx-HLS) -> turquesa suave
      out[di] = 45;
      out[di + 1] = 212;
      out[di + 2] = 191;
      out[di + 3] = 190;
      partialPx++;
    } else if (Math.abs(r - g) < 15 && Math.abs(g - b) < 15 && r > 90 && r < 225) {
      // Nubes / sombra (DSWx-HLS) -> gris sutil
      out[di] = 148;
      out[di + 1] = 163;
      out[di + 2] = 184;
      out[di + 3] = 75;
      cloudPx++;
    } else if (b > r + 40 && b > g + 20) {
      // Cualquier tono azul de agua suavizado por interpolación
      out[di] = 6;
      out[di + 1] = 182;
      out[di + 2] = 212;
      out[di + 3] = 180;
      openPx++;
    } else if (g > r + 40 && g > b + 40) {
      out[di] = 16;
      out[di + 1] = 185;
      out[di + 2] = 129;
      out[di + 3] = 180;
      vegPx++;
    }
  }

  const denom = validPx > 0 ? validPx : totalPx;
  const stats = {
    openWaterPct: Math.round((openPx / denom) * 1000) / 10,
    vegWaterPct: Math.round((vegPx / denom) * 1000) / 10,
    partialWaterPct: Math.round((partialPx / denom) * 1000) / 10,
    cloudPct: Math.round((cloudPx / denom) * 1000) / 10,
    coveragePct: Math.round((validPx / totalPx) * 1000) / 10,
  };

  const png = encodePngRgba(decoded.width, decoded.height, out);
  const entry = { png, expiresAt: now + 6 * 60 * 60 * 1000, stats };
  if (nasaMaskCache.size >= 24) {
    const oldest = nasaMaskCache.keys().next().value;
    if (oldest) nasaMaskCache.delete(oldest);
  }
  nasaMaskCache.set(key, entry);
  return entry;
}

let swotCache: { data: SwotResponse; expiresAt: number } | null = null;

function loadSwotFromDisk(): SwotResponse | null {
  try {
    if (!fs.existsSync(NASA_SWOT_CACHE_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(NASA_SWOT_CACHE_FILE, 'utf8')) as SwotResponse;
    if (raw && raw.success && Array.isArray(raw.reaches) && raw.reaches.length > 0) {
      const age = Date.now() - new Date(raw.updatedAt).getTime();
      if (age < 12 * 60 * 60 * 1000) {
        return { ...raw, source: 'cache' };
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function fetchNasaSwotUruguay(): Promise<SwotResponse> {
  const now = Date.now();
  if (swotCache && now < swotCache.expiresAt) {
    return swotCache.data;
  }

  const fromDisk = loadSwotFromDisk();
  if (fromDisk) {
    swotCache = { data: fromDisk, expiresAt: now + 6 * 60 * 60 * 1000 };
    return fromDisk;
  }

  const startIso = new Date(now - 180 * 86400e3).toISOString().slice(0, 19) + 'Z';
  const endIso = new Date(now + 86400e3).toISOString().slice(0, 19) + 'Z';

  try {
    const reaches: SwotReachSummary[] = await Promise.all(
      SWOT_URUGUAY_REACHES.map(async (meta) => {
        const url = `${NASA_HYDROCRON_URL}?feature=Reach&feature_id=${encodeURIComponent(meta.reachId)}&start_time=${encodeURIComponent(startIso)}&end_time=${encodeURIComponent(endIso)}&fields=reach_id,time_str,wse,width,slope,reach_q&output=geojson`;
        const resp = await fetch(url, { signal: AbortSignal.timeout(15000) });
        if (!resp.ok) throw new Error(`Hydrocron HTTP ${resp.status}`);
        const json = (await resp.json()) as {
          results?: {
            geojson?: {
              features?: Array<{
                properties?: {
                  time_str?: string;
                  wse?: string | number;
                  width?: string | number;
                  slope?: string | number;
                  reach_q?: string | number;
                };
              }>;
            };
          };
        };

        const rawFeatures = json.results?.geojson?.features || [];
        const observations: SwotObservation[] = [];

        for (const feat of rawFeatures) {
          const p = feat.properties;
          if (!p || !p.time_str || p.time_str === 'no_data') continue;
          const wse = Number(p.wse);
          const width = Number(p.width);
          const q = Number(p.reach_q);
          if (!Number.isFinite(wse) || wse < -5 || wse > 30) continue;
          if (Number.isFinite(q) && q > 2) continue;
          const ms = Date.parse(p.time_str);
          if (!Number.isFinite(ms)) continue;
          const fmt = formatArgentinaFromUnix(Math.floor(ms / 1000));
          const slopeNum = Number(p.slope);
          observations.push({
            timeIso: p.time_str,
            dateLabel: fmt.fecha.slice(0, 5),
            fullDateLabel: fmt.label,
            wse: Math.round(wse * 100) / 100,
            width: Number.isFinite(width) && width > 0 ? Math.round(width) : 0,
            slope: Number.isFinite(slopeNum) ? slopeNum : null,
          });
        }

        observations.sort((a, b) => Date.parse(a.timeIso) - Date.parse(b.timeIso));
        const latest = observations[observations.length - 1] || null;
        const prev = observations.length >= 2 ? observations[observations.length - 2] : null;
        const diffWse = latest && prev ? Math.round((latest.wse - prev.wse) * 100) / 100 : 0;

        return {
          reachId: meta.reachId,
          label: meta.label,
          shortLabel: meta.shortLabel,
          lat: meta.lat,
          lng: meta.lng,
          latestWse: latest ? latest.wse : null,
          prevWse: prev ? prev.wse : null,
          diffWse,
          latestWidth: latest ? latest.width : null,
          latestDate: latest ? latest.fullDateLabel : null,
          observations,
        };
      }),
    );

    const payload: SwotResponse = {
      success: true,
      source: 'nasa-swot-hydrocron',
      updatedAt: new Date().toISOString(),
      datumNote: 'Elevación referida al geoide EGM2008 (cercana al nivel medio del mar; no es la regla de Puerto Local).',
      reaches,
    };
    safeWriteJson(NASA_SWOT_CACHE_FILE, payload);
    swotCache = { data: payload, expiresAt: now + 6 * 60 * 60 * 1000 };
    return payload;
  } catch (err) {
    console.warn('No se pudieron obtener datos de NASA SWOT Hydrocron:', err instanceof Error ? err.message : err);
    if (swotCache) return { ...swotCache.data, source: 'cache' };
    return {
      success: false,
      source: 'nasa-swot-hydrocron',
      updatedAt: new Date().toISOString(),
      datumNote: '',
      reaches: [],
      error: 'No se pudo consultar NASA SWOT temporalmente.',
    };
  }
}

// =============================================================================
// CLIMA, SUDESTADA Y CAUDAL REGIONAL (OPEN-METEO + COPERNICUS GloFAS)
// =============================================================================

let weatherFloodCache: { data: WeatherFloodResponse; expiresAt: number } | null = null;

function degToCompassEs(deg: number | null): string {
  if (deg === null || !Number.isFinite(deg)) return '—';
  const dirs = ['N', 'NNE', 'NE', 'ENE', 'E', 'ESE', 'SE', 'SSE', 'S', 'SSO', 'SO', 'OSO', 'O', 'ONO', 'NO', 'NNO'];
  return dirs[Math.round(((deg % 360) + 360) % 360 / 22.5) % 16];
}

function isSudestadaWind(dirDeg: number, speedKmh: number, gustKmh: number): boolean {
  // Viento del cuadrante ESE -> SE -> SSE -> S (105° a 195°) que frena el desagüe hacia el Río Uruguay
  const inSector = dirDeg >= 105 && dirDeg <= 195;
  return inSector && (speedKmh >= 18 || gustKmh >= 30);
}

async function fetchWeatherAndFlood(): Promise<WeatherFloodResponse> {
  const now = Date.now();
  if (weatherFloodCache && now < weatherFloodCache.expiresAt) {
    return weatherFloodCache.data;
  }

  try {
    const wxUrl =
      'https://api.open-meteo.com/v1/forecast?latitude=-33.0125&longitude=-58.5045&current=temperature_2m,precipitation,wind_speed_10m,wind_direction_10m,wind_gusts_10m,surface_pressure&hourly=precipitation,wind_speed_10m,wind_direction_10m,wind_gusts_10m&past_days=3&forecast_days=3&timezone=America/Argentina/Buenos_Aires';
    const floodUrl =
      'https://flood-api.open-meteo.com/v1/flood?latitude=-33.01&longitude=-58.51&daily=river_discharge&past_days=7&forecast_days=14';

    const [wxResp, floodResp] = await Promise.all([
      fetch(wxUrl, { signal: AbortSignal.timeout(10000) }),
      fetch(floodUrl, { signal: AbortSignal.timeout(10000) }),
    ]);

    if (!wxResp.ok) throw new Error(`Open-Meteo HTTP ${wxResp.status}`);
    const wx = (await wxResp.json()) as {
      current?: {
        temperature_2m?: number;
        precipitation?: number;
        wind_speed_10m?: number;
        wind_direction_10m?: number;
        wind_gusts_10m?: number;
        surface_pressure?: number;
      };
      hourly?: {
        time?: string[];
        precipitation?: Array<number | null>;
        wind_speed_10m?: Array<number | null>;
        wind_direction_10m?: Array<number | null>;
        wind_gusts_10m?: Array<number | null>;
      };
    };

    const curTemp = Number.isFinite(wx.current?.temperature_2m) ? Number(wx.current!.temperature_2m) : null;
    const curPrecip = Number.isFinite(wx.current?.precipitation) ? Number(wx.current!.precipitation) : null;
    const curWind = Number.isFinite(wx.current?.wind_speed_10m) ? Number(wx.current!.wind_speed_10m) : null;
    const curGust = Number.isFinite(wx.current?.wind_gusts_10m) ? Number(wx.current!.wind_gusts_10m) : null;
    const curDir = Number.isFinite(wx.current?.wind_direction_10m) ? Number(wx.current!.wind_direction_10m) : null;
    const curPress = Number.isFinite(wx.current?.surface_pressure) ? Number(wx.current!.surface_pressure) : null;

    const times = wx.hourly?.time || [];
    const precips = wx.hourly?.precipitation || [];
    const winds = wx.hourly?.wind_speed_10m || [];
    const dirs = wx.hourly?.wind_direction_10m || [];
    const gusts = wx.hourly?.wind_gusts_10m || [];

    // Encontrar la hora actual en el array horario (local Argentina UTC-3)
    const nowArgMs = now - 3 * 3600e3;
    const nowArgDate = new Date(nowArgMs);
    const nowHourKey = `${nowArgDate.getUTCFullYear()}-${pad2(nowArgDate.getUTCMonth() + 1)}-${pad2(nowArgDate.getUTCDate())}T${pad2(nowArgDate.getUTCHours())}`;
    let splitIdx = times.findIndex((t) => t.startsWith(nowHourKey));
    if (splitIdx < 0) splitIdx = Math.min(72, Math.floor(times.length / 2));

    let past72hMm = 0;
    for (let i = Math.max(0, splitIdx - 72); i < splitIdx; i++) {
      const v = Number(precips[i]);
      if (Number.isFinite(v) && v > 0) past72hMm += v;
    }

    let next72hMm = 0;
    let sudHours = 0;
    let peakGust = 0;
    let peakDir = 135;
    let firstLabel: string | null = null;

    for (let i = splitIdx; i < Math.min(times.length, splitIdx + 72); i++) {
      const p = Number(precips[i]);
      if (Number.isFinite(p) && p > 0) next72hMm += p;

      const ws = Number(winds[i] ?? 0);
      const wg = Number(gusts[i] ?? ws);
      const wd = Number(dirs[i] ?? -1);
      if (wd >= 0 && isSudestadaWind(wd, ws, wg)) {
        sudHours++;
        if (!firstLabel && times[i]) {
          const m = times[i].match(/^(\d{4})-(\d{2})-(\d{2})T(\d{2})/);
          if (m) firstLabel = `${m[3]}/${m[2]} ${m[4]}:00 hs`;
        }
        if (wg >= peakGust) {
          peakGust = wg;
          peakDir = wd;
        }
      }
    }

    // Caudal GloFAS (Open-Meteo Flood API)
    const todayArgIso = `${nowArgDate.getUTCFullYear()}-${pad2(nowArgDate.getUTCMonth() + 1)}-${pad2(nowArgDate.getUTCDate())}`;
    const points: FloodDischargePoint[] = [];
    if (floodResp.ok) {
      const flood = (await floodResp.json()) as {
        daily?: { time?: string[]; river_discharge?: Array<number | null> };
      };
      const fTimes = flood.daily?.time || [];
      const fVals = flood.daily?.river_discharge || [];
      for (let i = 0; i < Math.min(fTimes.length, fVals.length); i++) {
        const val = Number(fVals[i]);
        const iso = String(fTimes[i] || '');
        if (!Number.isFinite(val) || !iso) continue;
        const m = iso.match(/^(\d{4})-(\d{2})-(\d{2})/);
        points.push({
          dateIso: iso,
          label: m ? `${m[3]}/${m[2]}` : iso,
          discharge: Math.round(val * 10) / 10,
          isForecast: iso > todayArgIso,
        });
      }
    }

    const pastOrToday = points.filter((p) => !p.isForecast);
    const future = points.filter((p) => p.isForecast);
    const latestDischarge = pastOrToday[pastOrToday.length - 1]?.discharge ?? points[0]?.discharge ?? null;
    let peakForecast: number | null = null;
    let peakForecastLabel: string | null = null;
    for (const fp of future) {
      if (peakForecast === null || fp.discharge > peakForecast) {
        peakForecast = fp.discharge;
        peakForecastLabel = fp.label;
      }
    }

    let trend: 'sube' | 'baja' | 'estable' = 'estable';
    if (latestDischarge !== null && future.length >= 2) {
      const nextAvg = future.slice(0, Math.min(4, future.length)).reduce((s, p) => s + p.discharge, 0) / Math.min(4, future.length);
      if (nextAvg > latestDischarge * 1.15 && nextAvg - latestDischarge > 25) trend = 'sube';
      else if (nextAvg < latestDischarge * 0.85 && latestDischarge - nextAvg > 25) trend = 'baja';
    }

    const payload: WeatherFloodResponse = {
      success: true,
      updatedAt: new Date().toISOString(),
      current: {
        tempC: curTemp !== null ? Math.round(curTemp * 10) / 10 : null,
        precipMm: curPrecip !== null ? Math.round(curPrecip * 10) / 10 : null,
        windSpeedKmh: curWind !== null ? Math.round(curWind) : null,
        windGustsKmh: curGust !== null ? Math.round(curGust) : null,
        windDirDeg: curDir !== null ? Math.round(curDir) : null,
        windCompass: degToCompassEs(curDir),
        pressureHpa: curPress !== null ? Math.round(curPress) : null,
        sudestadaNow: curDir !== null && curWind !== null ? isSudestadaWind(curDir, curWind, curGust ?? curWind) : false,
      },
      rain: {
        past72hMm: Math.round(past72hMm * 10) / 10,
        next72hMm: Math.round(next72hMm * 10) / 10,
        saturated: past72hMm >= 30,
      },
      sudestadaForecast: {
        activeInNext72h: sudHours >= 3,
        hoursCount: sudHours,
        peakGustKmh: Math.round(peakGust),
        peakDirDeg: Math.round(peakDir),
        peakCompass: degToCompassEs(sudHours > 0 ? peakDir : null),
        firstLabel,
      },
      discharge: {
        source: 'Copernicus GloFAS / Open-Meteo',
        trend,
        latest: latestDischarge,
        peakForecast,
        peakForecastLabel,
        points,
      },
    };

    weatherFloodCache = { data: payload, expiresAt: now + 20 * 60 * 1000 };
    return payload;
  } catch (err) {
    console.warn('Error consultando clima y caudal (Open-Meteo):', err instanceof Error ? err.message : err);
    if (weatherFloodCache) return weatherFloodCache.data;
    return {
      success: false,
      updatedAt: new Date().toISOString(),
      current: {
        tempC: null,
        precipMm: null,
        windSpeedKmh: null,
        windGustsKmh: null,
        windDirDeg: null,
        windCompass: '—',
        pressureHpa: null,
        sudestadaNow: false,
      },
      rain: { past72hMm: 0, next72hMm: 0, saturated: false },
      sudestadaForecast: {
        activeInNext72h: false,
        hoursCount: 0,
        peakGustKmh: 0,
        peakDirDeg: 0,
        peakCompass: '—',
        firstLabel: null,
      },
      discharge: {
        source: 'Copernicus GloFAS / Open-Meteo',
        trend: 'estable',
        latest: null,
        peakForecast: null,
        peakForecastLabel: null,
        points: [],
      },
      error: 'No se pudieron consultar lluvia, viento y caudal en este momento.',
    };
  }
}

// =============================================================================
// BARRIOS OFICIALES + SALUD Y BOMBEROS (GEO.GUALEGUAYCHU.GOV.AR)
// =============================================================================

function formatSpanishTitleCase(raw: string): string {
  const lowerWords = new Set(['de', 'del', 'la', 'las', 'el', 'los', 'al', 'y', 'en']);
  return String(raw || '')
    .trim()
    .toLowerCase()
    .split(/\s+/)
    .map((word, idx) => {
      if (idx > 0 && lowerWords.has(word)) return word;
      return word.charAt(0).toUpperCase() + word.slice(1);
    })
    .join(' ');
}

function pointInRing(lat: number, lng: number, ring: Array<[number, number]>): boolean {
  let inside = false;
  for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
    const yi = ring[i][0];
    const xi = ring[i][1];
    const yj = ring[j][0];
    const xj = ring[j][1];
    const intersect = yi > lat !== yj > lat && lng < ((xj - xi) * (lat - yi)) / (yj - yi + 1e-12) + xi;
    if (intersect) inside = !inside;
  }
  return inside;
}

let barriosCache: { data: NeighborhoodsResponse; expiresAt: number } | null = null;

function loadBarriosFromDisk(): NeighborhoodsResponse | null {
  try {
    if (!fs.existsSync(BARRIOS_CACHE_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(BARRIOS_CACHE_FILE, 'utf8')) as NeighborhoodsResponse;
    if (raw && raw.success && Array.isArray(raw.neighborhoods) && raw.neighborhoods.length > 0) {
      const age = Date.now() - new Date(raw.updatedAt).getTime();
      if (age < 14 * 24 * 60 * 60 * 1000) {
        return { ...raw, source: 'cache' };
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function fetchNeighborhoods(): Promise<NeighborhoodsResponse> {
  const now = Date.now();
  if (barriosCache && now < barriosCache.expiresAt) return barriosCache.data;

  const fromDisk = loadBarriosFromDisk();
  if (fromDisk) {
    barriosCache = { data: fromDisk, expiresAt: now + 6 * 60 * 60 * 1000 };
    return fromDisk;
  }

  try {
    const [grid, resp] = await Promise.all([
      getElevationGrid(),
      fetch(`${MUNICIPAL_GEOSERVER_WFS}?service=WFS&version=1.0.0&request=GetFeature&typeName=gis:barrios&outputFormat=application/json&srsName=EPSG:4326`, {
        signal: AbortSignal.timeout(15000),
      }),
    ]);
    if (!resp.ok) throw new Error(`GeoServer barrios HTTP ${resp.status}`);
    const json = (await resp.json()) as { features?: GeoJsonFeature[] };
    const features = Array.isArray(json.features) ? json.features : [];

    const neighborhoods: NeighborhoodSummary[] = [];

    for (const f of features) {
      const rawName = String(f.properties?.nombre || '').trim();
      if (!rawName) continue;
      const multi = f.geometry?.coordinates;
      if (!Array.isArray(multi)) continue;

      // Extraer el polígono más grande del MultiPolygon
      let bestRing: Array<[number, number]> = [];
      for (const poly of multi) {
        if (!Array.isArray(poly) || !Array.isArray(poly[0])) continue;
        const ringPts: Array<[number, number]> = [];
        for (const p of poly[0]) {
          if (!Array.isArray(p) || p.length < 2) continue;
          const lng = Number(p[0]);
          const lat = Number(p[1]);
          if (Number.isFinite(lat) && Number.isFinite(lng)) {
            ringPts.push([lat, lng]);
          }
        }
        if (ringPts.length > bestRing.length) bestRing = ringPts;
      }
      if (bestRing.length < 4) continue;

      let minLat = Number.POSITIVE_INFINITY;
      let maxLat = Number.NEGATIVE_INFINITY;
      let minLng = Number.POSITIVE_INFINITY;
      let maxLng = Number.NEGATIVE_INFINITY;
      for (const [lat, lng] of bestRing) {
        if (lat < minLat) minLat = lat;
        if (lat > maxLat) maxLat = lat;
        if (lng < minLng) minLng = lng;
        if (lng > maxLng) maxLng = lng;
      }

      // Muestrear 14x14 puntos dentro del polígono usando nuestra grilla calibrada IGM
      const samples: number[] = [];
      let sumLat = 0;
      let sumLng = 0;
      const steps = 14;
      for (let r = 0; r < steps; r++) {
        const lat = minLat + ((maxLat - minLat) * (r + 0.5)) / steps;
        for (let c = 0; c < steps; c++) {
          const lng = minLng + ((maxLng - minLng) * (c + 0.5)) / steps;
          if (!pointInRing(lat, lng, bestRing)) continue;
          samples.push(sampleGridBilinear(grid, lat, lng));
          sumLat += lat;
          sumLng += lng;
        }
      }

      if (samples.length === 0) {
        const cLat = (minLat + maxLat) * 0.5;
        const cLng = (minLng + maxLng) * 0.5;
        samples.push(sampleGridBilinear(grid, cLat, cLng));
        sumLat = cLat;
        sumLng = cLng;
      }

      samples.sort((a, b) => a - b);
      const centerLat = Math.round((sumLat / samples.length) * 1e5) / 1e5;
      const centerLng = Math.round((sumLng / samples.length) * 1e5) / 1e5;
      const qCount = 41;
      const quantilesIgm: number[] = [];
      for (let i = 0; i < qCount; i++) {
        const pos = (i / (qCount - 1)) * (samples.length - 1);
        const lo = Math.floor(pos);
        const hi = Math.min(samples.length - 1, lo + 1);
        const t = pos - lo;
        const v = samples[lo] * (1 - t) + samples[hi] * t;
        quantilesIgm.push(Math.round(v * 100) / 100);
      }

      const simplifiedRing = douglasPeucker(bestRing, 0.00008).map(
        ([lat, lng]): [number, number] => [Math.round(lat * 1e5) / 1e5, Math.round(lng * 1e5) / 1e5],
      );

      neighborhoods.push({
        name: rawName,
        displayName: formatSpanishTitleCase(rawName),
        centerLat,
        centerLng,
        minIgm: quantilesIgm[0],
        medianIgm: quantilesIgm[Math.floor(qCount / 2)],
        maxIgm: quantilesIgm[qCount - 1],
        quantilesIgm,
        ring: simplifiedRing,
      });
    }

    neighborhoods.sort((a, b) => a.minIgm - b.minIgm);
    const payload: NeighborhoodsResponse = {
      success: true,
      source: 'geo.gualeguaychu.gov.ar',
      updatedAt: new Date().toISOString(),
      neighborhoods,
    };
    safeWriteJson(BARRIOS_CACHE_FILE, payload);
    barriosCache = { data: payload, expiresAt: now + 6 * 60 * 60 * 1000 };
    return payload;
  } catch (err) {
    console.warn('Error cargando barrios oficiales:', err instanceof Error ? err.message : err);
    return {
      success: false,
      source: 'geo.gualeguaychu.gov.ar',
      updatedAt: new Date().toISOString(),
      neighborhoods: [],
      error: 'No se pudieron cargar los barrios municipales.',
    };
  }
}

let facilitiesCache: { data: FacilitiesResponse; expiresAt: number } | null = null;

function loadFacilitiesFromDisk(): FacilitiesResponse | null {
  try {
    if (!fs.existsSync(FACILITIES_CACHE_FILE)) return null;
    const raw = JSON.parse(fs.readFileSync(FACILITIES_CACHE_FILE, 'utf8')) as FacilitiesResponse;
    if (raw && raw.success && Array.isArray(raw.facilities) && raw.facilities.length > 0) {
      const age = Date.now() - new Date(raw.updatedAt).getTime();
      if (age < 14 * 24 * 60 * 60 * 1000) {
        return { ...raw, source: 'cache' };
      }
    }
  } catch {
    return null;
  }
  return null;
}

async function fetchFacilities(): Promise<FacilitiesResponse> {
  const now = Date.now();
  if (facilitiesCache && now < facilitiesCache.expiresAt) return facilitiesCache.data;

  const fromDisk = loadFacilitiesFromDisk();
  if (fromDisk) {
    facilitiesCache = { data: fromDisk, expiresAt: now + 6 * 60 * 60 * 1000 };
    return fromDisk;
  }

  try {
    const [grid, saludResp, bombResp] = await Promise.all([
      getElevationGrid().catch(() => null),
      fetch(`${MUNICIPAL_GEOSERVER_WFS}?service=WFS&version=1.0.0&request=GetFeature&typeName=gis:edificio_de_salud&outputFormat=application/json&srsName=EPSG:4326`, {
        signal: AbortSignal.timeout(12000),
      }),
      fetch(`${MUNICIPAL_GEOSERVER_WFS}?service=WFS&version=1.0.0&request=GetFeature&typeName=gis:cuartel_de_bomberos&outputFormat=application/json&srsName=EPSG:4326`, {
        signal: AbortSignal.timeout(12000),
      }),
    ]);

    const facilities: CriticalFacility[] = [];
    const parsePointFeature = (f: GeoJsonFeature, kind: 'salud' | 'bomberos', idx: number) => {
      const coords = f.geometry?.coordinates;
      let pt: number[] | null = null;
      if (Array.isArray(coords) && typeof coords[0] === 'number') {
        pt = coords as number[];
      } else if (Array.isArray(coords) && Array.isArray(coords[0])) {
        pt = coords[0] as number[];
      }
      if (!pt || pt.length < 2) return;
      const lng = Number(pt[0]);
      const lat = Number(pt[1]);
      if (!Number.isFinite(lat) || !Number.isFinite(lng)) return;
      const name = cleanText(String(f.properties?.fna || f.properties?.nam || (kind === 'bomberos' ? 'Cuartel de Bomberos' : 'Centro de Salud')));
      const address = cleanText(String(f.properties?.domicilio || ''));
      const sourceLabel = cleanText(String(f.properties?.fdc || f.properties?.sag || 'Mun. Gualeguaychú'));
      const elevationIgm = grid ? sampleGridBilinear(grid, lat, lng) : null;
      facilities.push({
        id: `${kind}-${idx}`,
        name,
        kind,
        lat: Math.round(lat * 1e5) / 1e5,
        lng: Math.round(lng * 1e5) / 1e5,
        address,
        sourceLabel,
        elevationIgm,
      });
    };

    if (saludResp.ok) {
      const j = (await saludResp.json()) as { features?: GeoJsonFeature[] };
      (j.features || []).forEach((f, idx) => parsePointFeature(f, 'salud', idx));
    }
    if (bombResp.ok) {
      const j = (await bombResp.json()) as { features?: GeoJsonFeature[] };
      (j.features || []).forEach((f, idx) => parsePointFeature(f, 'bomberos', idx));
    }

    const payload: FacilitiesResponse = {
      success: true,
      source: 'geo.gualeguaychu.gov.ar',
      updatedAt: new Date().toISOString(),
      facilities,
    };
    safeWriteJson(FACILITIES_CACHE_FILE, payload);
    facilitiesCache = { data: payload, expiresAt: now + 6 * 60 * 60 * 1000 };
    return payload;
  } catch (err) {
    console.warn('Error cargando edificios de salud y bomberos:', err instanceof Error ? err.message : err);
    return {
      success: false,
      source: 'geo.gualeguaychu.gov.ar',
      updatedAt: new Date().toISOString(),
      facilities: [],
      error: 'No se pudieron cargar centros de salud y bomberos.',
    };
  }
}

function sampleGridBilinear(grid: ElevationGridResponse, lat: number, lng: number): number {
  const { south, west, north, east } = grid.bounds;
  const u = Math.max(0, Math.min(1, (lng - west) / (east - west)));
  const v = Math.max(0, Math.min(1, (lat - south) / (north - south)));
  const x = u * (grid.cols - 1);
  const y = v * (grid.rows - 1);
  const x0 = Math.floor(x);
  const y0 = Math.floor(y);
  const x1 = Math.min(grid.cols - 1, x0 + 1);
  const y1 = Math.min(grid.rows - 1, y0 + 1);
  const tx = x - x0;
  const ty = y - y0;

  const q00 = grid.elevations[y0 * grid.cols + x0];
  const q10 = grid.elevations[y0 * grid.cols + x1];
  const q01 = grid.elevations[y1 * grid.cols + x0];
  const q11 = grid.elevations[y1 * grid.cols + x1];

  const a = q00 * (1 - tx) + q10 * tx;
  const b = q01 * (1 - tx) + q11 * tx;
  return Math.round((a * (1 - ty) + b * ty) * 100) / 100;
}

async function fetchPointElevation(lat: number, lng: number): Promise<ElevationPointResponse> {
  const tessaKey = process.env.TESSADEM_API_KEY?.trim();
  if (tessaKey) {
    try {
      const url = `https://tessadem.com/api/elevation?mode=points&locations=${lat},${lng}&unit=meters&key=${encodeURIComponent(tessaKey)}`;
      const resp = await fetch(url, { signal: AbortSignal.timeout(8000) });
      if (resp.ok) {
        const json = (await resp.json()) as { results?: Array<{ elevation: number }> };
        const elev = Number(json.results?.[0]?.elevation);
        if (Number.isFinite(elev)) {
          return { success: true, source: 'tessadem', lat, lng, elevation: Math.round(elev * 100) / 100 };
        }
      }
    } catch {
      // Fallback below
    }
  }

  if (elevationGridCache) {
    return {
      success: true,
      source: 'grid',
      lat,
      lng,
      elevation: sampleGridBilinear(elevationGridCache, lat, lng),
    };
  }

  try {
    const url = `https://api.opentopodata.org/v1/mapzen?locations=${lat},${lng}`;
    const resp = await fetch(url, { signal: AbortSignal.timeout(7000) });
    if (resp.ok) {
      const json = (await resp.json()) as { results?: Array<{ elevation: number }> };
      const elev = Number(json.results?.[0]?.elevation);
      if (Number.isFinite(elev)) {
        return { success: true, source: 'opentopodata', lat, lng, elevation: Math.round(elev * 100) / 100 };
      }
    }
  } catch {
    // Fallback below
  }

  return {
    success: false,
    source: 'mapzen-terrarium',
    lat,
    lng,
    elevation: 0,
    error: 'No se pudo consultar la elevación de ese punto.',
  };
}

// =============================================================================
// ALERTAS ANÓNIMAS PERSISTENTES (SIN REGISTRO, POR DEVICE ID)
// =============================================================================

function loadAlerts(): UserAlert[] {
  try {
    if (!fs.existsSync(ALERTS_FILE)) return [];
    const data = JSON.parse(fs.readFileSync(ALERTS_FILE, 'utf8'));
    return Array.isArray(data) ? (data as UserAlert[]) : [];
  } catch {
    return [];
  }
}

function saveAlerts(alerts: UserAlert[]): void {
  safeWriteJson(ALERTS_FILE, alerts);
}

function isValidDeviceId(id: string): boolean {
  return /^[a-zA-Z0-9_-]{8,80}$/.test(id);
}

// =============================================================================
// SERVIDOR EXPRESS + VITE
// =============================================================================

async function startServer(): Promise<void> {
  const app = express();
  app.use(express.json({ limit: '100kb' }));

  app.get('/api/river', async (_req, res) => {
    const data = await fetchRiverReadings();
    res.json(data);
  });

  app.get('/api/detalles', async (_req, res) => {
    const csvRows = await fetchPublicSheetCsv('DETALLES');
    if (csvRows && csvRows.length > 0) {
      const milestones: FloodMilestone[] = [];
      for (const cols of csvRows) {
        const altura = Number.parseFloat(String(cols[0] || '').replace(',', '.'));
        const evento = cleanText(cols[1] || '');
        const folderUrl = safeHttpUrl(cols[2] || '');
        if (!Number.isFinite(altura) || !evento) continue;
        milestones.push({
          altura,
          evento,
          tipo: altura >= 3.8 ? 'historica' : altura >= 3.5 ? 'evacuacion' : altura >= 2.9 ? 'alerta' : 'observacion',
          folderUrl: folderUrl || undefined,
        });
      }
      if (milestones.length > 0) {
        milestones.sort((a, b) => a.altura - b.altura);
        res.json({ success: true, source: 'google-sheets', data: milestones });
        return;
      }
    }
    res.json({ success: true, source: 'official-base', data: OFFICIAL_MILESTONES });
  });

  app.get('/api/informaciones', async (_req, res) => {
    const csvRows = await fetchPublicSheetCsv('INFORMACIONES');
    const items: CommunityInfoItem[] = [];
    if (csvRows && csvRows.length > 0) {
      for (const cols of csvRows) {
        const item: CommunityInfoItem = {
          novedad: cleanText(cols[0] || ''),
          tipo: cleanText(cols[1] || ''),
          enlace: safeHttpUrl(cols[2] || ''),
          celular: cleanText(cols[3] || '').replace(/[^0-9+\s-]/g, ''),
          mail: cleanText(cols[4] || ''),
          entidad: cleanText(cols[5] || ''),
          masInformacion: cleanText(cols[6] || ''),
        };
        if (item.novedad || item.entidad) items.push(item);
      }
    }
    res.json({ success: true, data: items });
  });

  app.get('/api/news', async (_req, res) => {
    const result = await fetchLocalNews();
    res.json({ success: true, updatedAt: result.updatedAt, items: result.items });
  });

  app.get('/api/elevation/grid', async (_req, res) => {
    try {
      const grid = await getElevationGrid();
      res.json(grid);
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Error consultando topografía',
      });
    }
  });

  app.get('/api/elevation/point', async (req, res) => {
    const lat = Number.parseFloat(String(req.query.lat ?? ''));
    const lng = Number.parseFloat(String(req.query.lng ?? ''));
    if (!Number.isFinite(lat) || !Number.isFinite(lng) || lat < -33.35 || lat > -32.65 || lng < -58.85 || lng > -58.15) {
      res.status(400).json({ success: false, error: 'Coordenadas fuera del área de Gualeguaychú.' });
      return;
    }
    const result = await fetchPointElevation(lat, lng);
    res.json(result);
  });

  app.get('/api/flood-history', async (_req, res) => {
    const data = await fetchFloodHistory();
    res.json(data);
  });

  app.get('/api/contours', async (_req, res) => {
    const data = await fetchContours();
    if (!data.success) {
      res.status(502).json(data);
      return;
    }
    res.json(data);
  });

  app.get('/api/nasa/water-passes', async (req, res) => {
    const sensorRaw = String(req.query.sensor || 's1').toLowerCase();
    const sensor: NasaWaterSensor = sensorRaw === 'hls' ? 'hls' : 's1';
    const data = await fetchNasaWaterPasses(sensor);
    res.status(data.success ? 200 : 502).json(data);
  });

  app.get('/api/nasa/water-mask', async (req, res) => {
    const sensorRaw = String(req.query.sensor || 's1').toLowerCase();
    const sensor: NasaWaterSensor = sensorRaw === 'hls' ? 'hls' : 's1';
    const rasterId = String(req.query.rasterId || 'composite').trim();
    if (rasterId !== 'latest' && rasterId !== 'composite' && !/^\d{1,12}$/.test(rasterId)) {
      res.status(400).json({ success: false, error: 'Parámetro rasterId inválido.' });
      return;
    }
    try {
      const result = await fetchNasaWaterMaskPng(sensor, rasterId);
      res.setHeader('Content-Type', 'image/png');
      res.setHeader('Cache-Control', 'public, max-age=3600');
      res.setHeader('X-Water-Open-Pct', String(result.stats.openWaterPct));
      res.setHeader('X-Water-Veg-Pct', String(result.stats.vegWaterPct));
      res.setHeader('X-Water-Partial-Pct', String(result.stats.partialWaterPct));
      res.setHeader('X-Water-Cloud-Pct', String(result.stats.cloudPct));
      res.setHeader('X-Swath-Coverage-Pct', String(result.stats.coveragePct));
      res.send(result.png);
    } catch (err) {
      res.status(502).json({
        success: false,
        error: err instanceof Error ? err.message : 'Error generando máscara satelital NASA.',
      });
    }
  });

  app.get('/api/nasa/swot', async (_req, res) => {
    const data = await fetchNasaSwotUruguay();
    res.status(data.success ? 200 : 502).json(data);
  });

  app.get('/api/weather-flood', async (_req, res) => {
    const data = await fetchWeatherAndFlood();
    res.status(data.success ? 200 : 502).json(data);
  });

  app.get('/api/neighborhoods', async (_req, res) => {
    const data = await fetchNeighborhoods();
    res.status(data.success ? 200 : 502).json(data);
  });

  app.get('/api/facilities', async (_req, res) => {
    const data = await fetchFacilities();
    res.status(data.success ? 200 : 502).json(data);
  });

  app.get('/api/alerts', (req, res) => {
    const deviceId = String(req.query.deviceId || '').trim();
    if (!isValidDeviceId(deviceId)) {
      res.status(400).json({ success: false, error: 'Identificador de dispositivo inválido.' });
      return;
    }
    const alerts = loadAlerts().filter((a) => a.deviceId === deviceId);
    res.json({ success: true, alerts });
  });

  app.post('/api/alerts', async (req, res) => {
    const body = req.body as Record<string, unknown>;
    const deviceId = String(body.deviceId || '').trim();
    const portRaw = String(body.port || 'Puerto Local').trim();
    const threshold = Number.parseFloat(String(body.threshold ?? '').replace(',', '.'));
    const label = cleanText(String(body.label || '')).slice(0, 60);
    const email = String(body.email || '').trim().toLowerCase().slice(0, 120);
    const soundEnabled = body.soundEnabled !== false;

    if (!isValidDeviceId(deviceId)) {
      res.status(400).json({ success: false, error: 'Identificador anónimo inválido.' });
      return;
    }
    if (portRaw !== 'Puerto Local' && portRaw !== 'Puerto Boca') {
      res.status(400).json({ success: false, error: 'Seleccioná Puerto Local o Puerto Boca.' });
      return;
    }
    if (!Number.isFinite(threshold) || threshold < 0.5 || threshold > 10) {
      res.status(400).json({ success: false, error: 'La cota debe estar entre 0,50 m y 10,00 m.' });
      return;
    }
    if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) {
      res.status(400).json({ success: false, error: 'El correo opcional no tiene un formato válido.' });
      return;
    }

    const port: RiverPort = portRaw;
    const alerts = loadAlerts();
    const mine = alerts.filter((a) => a.deviceId === deviceId);
    if (mine.length >= 20) {
      res.status(429).json({ success: false, error: 'Alcanzaste el límite de 20 alertas activas por dispositivo.' });
      return;
    }
    const duplicate = mine.find((a) => a.port === port && Math.abs(a.threshold - threshold) < 0.01);
    if (duplicate) {
      res.status(409).json({ success: false, error: `Ya tenés una alerta en ${port} a ${threshold.toFixed(2)} m.` });
      return;
    }

    const river = await fetchRiverReadings();
    const currentVal = port === 'Puerto Boca' ? river.latest?.alturaBoca ?? null : river.latest?.altura ?? null;
    const triggeredNow = currentVal !== null && currentVal >= threshold;

    const alert: UserAlert = {
      id: `alt_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`,
      deviceId,
      port,
      threshold: Math.round(threshold * 100) / 100,
      label,
      email,
      soundEnabled,
      createdAt: new Date().toISOString(),
      triggeredAt: triggeredNow ? new Date().toISOString() : null,
    };

    alerts.unshift(alert);
    saveAlerts(alerts);

    res.status(201).json({
      success: true,
      alert,
      triggeredNow,
      currentHeight: currentVal,
    });
  });

  app.delete('/api/alerts/:id', (req, res) => {
    const id = String(req.params.id || '').trim();
    const deviceId = String(req.query.deviceId || req.headers['x-device-id'] || '').trim();
    if (!isValidDeviceId(deviceId) || !id) {
      res.status(400).json({ success: false, error: 'Solicitud inválida.' });
      return;
    }

    const alerts = loadAlerts();
    const idx = alerts.findIndex((a) => a.id === id && a.deviceId === deviceId);
    if (idx === -1) {
      res.status(404).json({ success: false, error: 'Alerta no encontrada.' });
      return;
    }
    alerts.splice(idx, 1);
    saveAlerts(alerts);
    res.json({ success: true });
  });

  // Pre-warm elevation grid, historical flood lines, contours, barrios, facilities, weather and NASA data
  void fetchRiverReadings();
  void getElevationGrid().catch(() => {});
  void fetchFloodHistory().catch(() => {});
  void fetchContours().catch(() => {});
  void fetchNeighborhoods().catch(() => {});
  void fetchFacilities().catch(() => {});
  void fetchWeatherAndFlood().catch(() => {});
  void fetchNasaSwotUruguay().catch(() => {});
  void fetchNasaWaterPasses('s1').catch(() => {});

  if (process.env.NODE_ENV !== 'production') {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('/{*splat}', (_req, res) => {
      res.sendFile(path.join(distDir, 'index.html'));
    });
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`Río Gualeguaychú server listening on http://0.0.0.0:${PORT}`);
  });
}

void startServer();
