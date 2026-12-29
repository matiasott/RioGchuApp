/// <reference types="google.maps" />
import { useEffect, useMemo, useRef, useState } from 'react';
import {
  APIProvider,
  AdvancedMarker,
  InfoWindow,
  Map as GoogleMap,
  useMap,
  useMapsLibrary,
} from '@vis.gl/react-google-maps';
import type { MapMouseEvent } from '@vis.gl/react-google-maps';
import { Crosshair, Flame, Hospital, Info, Layers, LocateFixed, RotateCcw } from 'lucide-react';
import {
  GUALEGUAYCHU_CENTER,
  MAP_BOUNDS,
  OFFICIAL_MILESTONES,
  PUERTO_LOCAL_ZERO_IGM_M,
  REFERENCE_LANDMARKS,
  SIMULATION_PRESETS,
} from '../shared/constants';
import type {
  ContourLine,
  ContoursResponse,
  CriticalFacility,
  ElevationGridResponse,
  ElevationPointResponse,
  FloodHistoryResponse,
  HistoricalFloodEvent,
  NasaWaterPass,
  NasaWaterPassesResponse,
  NasaWaterSensor,
  NeighborhoodSummary,
  ReferenceLandmark,
  RiverReading,
} from '../shared/types';
import { formatMeters } from '../utils/audio';

type BaseLayerType = 'satellite' | 'hybrid' | 'roadmap' | 'terrain';

interface FloodMapProps {
  currentHeight: number | null;
  grid: ElevationGridResponse | null;
  gridLoading: boolean;
  gridError: string | null;
  onRetryGrid: () => void;
  quotaExceeded: boolean;
  riverReadings?: RiverReading[];
  neighborhoods?: NeighborhoodSummary[];
  facilities?: CriticalFacility[];
}

interface InspectedPoint {
  lat: number;
  lng: number;
  elevation: number | null;
  source: string;
  loading: boolean;
  error: string | null;
}

const BASE_LAYER_OPTIONS: Array<{ id: BaseLayerType; label: string }> = [
  { id: 'satellite', label: 'Satélite' },
  { id: 'hybrid', label: 'Híbrido' },
  { id: 'roadmap', label: 'Mapa' },
  { id: 'terrain', label: 'Terreno' },
];

const CANVAS_SIZE = 320;
const RISK_BUFFER_M = 0.5;

function sampleBilinear(grid: ElevationGridResponse, u: number, v: number): number {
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

  return (q00 * (1 - tx) + q10 * tx) * (1 - ty) + (q01 * (1 - tx) + q11 * tx) * ty;
}

function buildOverlayDataUrl(
  grid: ElevationGridResponse,
  effectiveWaterLevel: number,
  showFlood: boolean,
  showRiskBuffer: boolean,
): string {
  const canvas = document.createElement('canvas');
  canvas.width = CANVAS_SIZE;
  canvas.height = CANVAS_SIZE;
  const ctx = canvas.getContext('2d');
  if (!ctx) return '';

  const img = ctx.createImageData(CANVAS_SIZE, CANVAS_SIZE);
  const data = img.data;
  const elevMatrix = new Float32Array(CANVAS_SIZE * CANVAS_SIZE);

  for (let py = 0; py < CANVAS_SIZE; py++) {
    // py=0 es el borde norte (v=1), py=max es el borde sur (v=0)
    const v = 1 - py / (CANVAS_SIZE - 1);
    for (let px = 0; px < CANVAS_SIZE; px++) {
      const u = px / (CANVAS_SIZE - 1);
      const elev = sampleBilinear(grid, u, v);
      elevMatrix[py * CANVAS_SIZE + px] = elev;
    }
  }

  for (let py = 0; py < CANVAS_SIZE; py++) {
    for (let px = 0; px < CANVAS_SIZE; px++) {
      const idx = py * CANVAS_SIZE + px;
      const elev = elevMatrix[idx];
      const depth = effectiveWaterLevel - elev;
      const p = idx * 4;

      let r = 0;
      let g = 0;
      let b = 0;
      let a = 0;

      if (showFlood && depth >= 0) {
        if (depth < 0.6) {
          r = 56;
          g = 189;
          b = 248;
          a = 150;
        } else if (depth < 1.5) {
          r = 2;
          g = 132;
          b = 199;
          a = 185;
        } else if (depth < 2.8) {
          r = 3;
          g = 105;
          b = 161;
          a = 210;
        } else {
          r = 30;
          g = 58;
          b = 138;
          a = 225;
        }
      } else if (showRiskBuffer && depth > -RISK_BUFFER_M && depth < 0) {
        // Franja ámbar de precaución (terreno a menos de 50 cm por encima de la cota simulada)
        r = 245;
        g = 158;
        b = 11;
        a = 150;
      }

      data[p] = r;
      data[p + 1] = g;
      data[p + 2] = b;
      data[p + 3] = a;
    }
  }

  ctx.putImageData(img, 0, 0);
  return canvas.toDataURL('image/png');
}

interface OverlayProps {
  grid: ElevationGridResponse;
  effectiveWaterLevel: number;
  showFlood: boolean;
  showRiskBuffer: boolean;
  opacity: number;
}

function TerrainGroundOverlay({
  grid,
  effectiveWaterLevel,
  showFlood,
  showRiskBuffer,
  opacity,
}: OverlayProps) {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');
  const overlayRef = useRef<google.maps.GroundOverlay | null>(null);
  const [debouncedLevel, setDebouncedLevel] = useState(effectiveWaterLevel);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      setDebouncedLevel(effectiveWaterLevel);
    }, 50);
    return () => window.clearTimeout(timer);
  }, [effectiveWaterLevel]);

  useEffect(() => {
    if (!map || !mapsLib) return;

    if (!showFlood && !showRiskBuffer) {
      if (overlayRef.current) {
        overlayRef.current.setMap(null);
        overlayRef.current = null;
      }
      return;
    }

    const url = buildOverlayDataUrl(
      grid,
      debouncedLevel,
      showFlood,
      showRiskBuffer,
    );
    if (!url) return;

    const bounds = {
      south: grid.bounds.south,
      west: grid.bounds.west,
      north: grid.bounds.north,
      east: grid.bounds.east,
    };

    const nextOverlay = new mapsLib.GroundOverlay(url, bounds, {
      opacity,
      clickable: false,
    });
    nextOverlay.setMap(map);

    if (overlayRef.current) {
      overlayRef.current.setMap(null);
    }
    overlayRef.current = nextOverlay;

    return () => {
      nextOverlay.setMap(null);
      if (overlayRef.current === nextOverlay) {
        overlayRef.current = null;
      }
    };
  }, [map, mapsLib, grid, debouncedLevel, showFlood, showRiskBuffer, opacity]);

  return null;
}

interface NasaWaterStats {
  openWaterPct: number;
  vegWaterPct: number;
  partialWaterPct: number;
  cloudPct: number;
  coveragePct: number;
}

function NasaWaterGroundOverlay({
  url,
  opacity,
}: {
  url: string | null;
  opacity: number;
}) {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');
  const overlayRef = useRef<google.maps.GroundOverlay | null>(null);

  useEffect(() => {
    if (!map || !mapsLib) return;
    if (!url) {
      if (overlayRef.current) {
        overlayRef.current.setMap(null);
        overlayRef.current = null;
      }
      return;
    }

    const bounds = {
      south: MAP_BOUNDS.south,
      west: MAP_BOUNDS.west,
      north: MAP_BOUNDS.north,
      east: MAP_BOUNDS.east,
    };

    const next = new mapsLib.GroundOverlay(url, bounds, {
      opacity: Math.max(0.35, Math.min(0.95, opacity + 0.1)),
      clickable: false,
    });
    next.setMap(map);

    if (overlayRef.current) {
      overlayRef.current.setMap(null);
    }
    overlayRef.current = next;

    return () => {
      next.setMap(null);
      if (overlayRef.current === next) {
        overlayRef.current = null;
      }
    };
  }, [map, mapsLib, url, opacity]);

  return null;
}

interface ProjectedContour {
  z: number;
  major: boolean;
  depression: boolean;
  minX: number;
  maxX: number;
  minY: number;
  maxY: number;
  // Coordenadas Web Mercator normalizadas [x0, y0, x1, y1, ...] en [0, 1]
  coords: Float64Array;
}

function projectToMercator(lat: number, lng: number): [number, number] {
  const x = (lng + 180) / 360;
  const sinLat = Math.sin((lat * Math.PI) / 180);
  const clamped = Math.max(-0.9999, Math.min(0.9999, sinLat));
  const y = 0.5 - Math.log((1 + clamped) / (1 - clamped)) / (4 * Math.PI);
  return [x, y];
}

function projectContours(contours: ContourLine[]): ProjectedContour[] {
  const result: ProjectedContour[] = [];
  for (const c of contours) {
    if (c.pts.length < 2) continue;
    const coords = new Float64Array(c.pts.length * 2);
    let minX = Number.POSITIVE_INFINITY;
    let maxX = Number.NEGATIVE_INFINITY;
    let minY = Number.POSITIVE_INFINITY;
    let maxY = Number.NEGATIVE_INFINITY;
    for (let i = 0; i < c.pts.length; i++) {
      const [mx, my] = projectToMercator(c.pts[i][0], c.pts[i][1]);
      coords[i * 2] = mx;
      coords[i * 2 + 1] = my;
      if (mx < minX) minX = mx;
      if (mx > maxX) maxX = mx;
      if (my < minY) minY = my;
      if (my > maxY) maxY = my;
    }
    result.push({
      z: c.z,
      major: c.major,
      depression: Boolean(c.depression),
      minX,
      maxX,
      minY,
      maxY,
      coords,
    });
  }
  return result;
}

function formatContourLabel(z: number): string {
  return Number.isInteger(z) ? `${z} m` : `${z.toFixed(1).replace('.', ',')} m`;
}

function drawContoursInBox(
  ctx: CanvasRenderingContext2D,
  projected: ProjectedContour[],
  width: number,
  height: number,
  toScreen: (mx: number, my: number) => [number, number],
  minMx: number,
  maxMx: number,
  minMy: number,
  maxMy: number,
  isDarkBase: boolean,
  zoom: number,
  alphaScale: number,
) {
  const showMinor = zoom >= 12;
  const showMajorLabels = zoom >= 13;
  const showMinorLabels = zoom >= 15;

  const minorHalo = isDarkBase ? 'rgba(15, 23, 42, 0.50)' : 'rgba(255, 255, 255, 0.65)';
  const minorStroke = isDarkBase ? 'rgba(241, 245, 249, 0.80)' : 'rgba(180, 83, 9, 0.68)';
  const majorHalo = isDarkBase ? 'rgba(15, 23, 42, 0.78)' : 'rgba(255, 255, 255, 0.90)';
  const majorStroke = isDarkBase ? 'rgba(254, 240, 138, 0.98)' : 'rgba(146, 64, 14, 0.96)';
  const labelTextMajor = isDarkBase ? '#fef9c3' : '#78350f';
  const labelTextMinor = isDarkBase ? '#f1f5f9' : '#92400e';
  const labelHalo = isDarkBase ? 'rgba(15, 23, 42, 0.92)' : 'rgba(255, 255, 255, 0.95)';

  ctx.save();
  ctx.globalAlpha = alphaScale;
  ctx.lineJoin = 'round';
  ctx.lineCap = 'round';

  const visible: ProjectedContour[] = [];
  for (const c of projected) {
    if (!c.major && !showMinor) continue;
    if (c.maxX < minMx || c.minX > maxMx || c.maxY < minMy || c.minY > maxMy) continue;
    visible.push(c);
  }

  const tracePath = (coords: Float64Array) => {
    ctx.beginPath();
    const [x0, y0] = toScreen(coords[0], coords[1]);
    ctx.moveTo(x0, y0);
    for (let i = 2; i < coords.length; i += 2) {
      const [x, y] = toScreen(coords[i], coords[i + 1]);
      ctx.lineTo(x, y);
    }
  };

  // Pasada 1: curvas ordinarias (1 m) — halo y trazo continuo
  for (const c of visible) {
    if (c.major) continue;
    ctx.setLineDash(c.depression ? [5, 4] : []);
    tracePath(c.coords);
    ctx.strokeStyle = minorHalo;
    ctx.lineWidth = zoom >= 15 ? 2.6 : 2.1;
    ctx.stroke();
    ctx.strokeStyle = minorStroke;
    ctx.lineWidth = zoom >= 15 ? 1.3 : 1.05;
    ctx.stroke();
  }

  // Pasada 2: curvas maestras (5 m) — siempre encima para máxima legibilidad
  for (const c of visible) {
    if (!c.major) continue;
    ctx.setLineDash(c.depression ? [6, 4] : []);
    tracePath(c.coords);
    ctx.strokeStyle = majorHalo;
    ctx.lineWidth = zoom >= 15 ? 4.4 : 3.7;
    ctx.stroke();
    ctx.strokeStyle = majorStroke;
    ctx.lineWidth = zoom >= 15 ? 2.3 : 1.85;
    ctx.stroke();
  }

  ctx.setLineDash([]);

  // Pasada 3: etiquetas de cota alineadas al segmento recto más legible dentro del área
  if (showMajorLabels) {
    const placed: Array<[number, number]> = [];
    const pad = 28;
    const minSpacingSq = (zoom >= 15 ? 88 : 98) ** 2;
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';

    // Priorizar maestras primero
    for (let pass = 0; pass < 2; pass++) {
      const wantMajor = pass === 0;
      if (!wantMajor && !showMinorLabels) continue;
      ctx.font = wantMajor
        ? '700 10.5px "JetBrains Mono", ui-monospace, monospace'
        : '600 9.5px "JetBrains Mono", ui-monospace, monospace';

      for (const c of visible) {
        if (c.major !== wantMajor) continue;
        // En curvas ordinarias, priorizar cotas bajas críticas o pares para evitar saturación
        if (!c.major && c.z > 6 && Math.round(c.z) % 2 !== 0) continue;

        let bestLenSq = 28 * 28;
        let bestX = 0;
        let bestY = 0;
        let bestAngle = 0;
        let found = false;

        for (let i = 0; i < c.coords.length - 2; i += 2) {
          const [ax, ay] = toScreen(c.coords[i], c.coords[i + 1]);
          const [bx, by] = toScreen(c.coords[i + 2], c.coords[i + 3]);
          const mx = (ax + bx) * 0.5;
          const my = (ay + by) * 0.5;
          if (mx < pad || mx > width - pad || my < pad || my > height - pad) continue;
          const dx = bx - ax;
          const dy = by - ay;
          const lenSq = dx * dx + dy * dy;
          if (lenSq <= bestLenSq) continue;
          let angle = Math.atan2(dy, dx);
          if (angle > Math.PI / 2) angle -= Math.PI;
          if (angle < -Math.PI / 2) angle += Math.PI;
          bestLenSq = lenSq;
          bestX = mx;
          bestY = my;
          bestAngle = angle;
          found = true;
        }

        if (!found) continue;
        let collides = false;
        for (const [px, py] of placed) {
          const dSq = (bestX - px) ** 2 + (bestY - py) ** 2;
          if (dSq < minSpacingSq) {
            collides = true;
            break;
          }
        }
        if (collides) continue;
        placed.push([bestX, bestY]);

        const label = formatContourLabel(c.z);
        ctx.save();
        ctx.translate(bestX, bestY);
        ctx.rotate(bestAngle);
        ctx.lineWidth = wantMajor ? 3.8 : 3.2;
        ctx.strokeStyle = labelHalo;
        ctx.strokeText(label, 0, 0);
        ctx.fillStyle = wantMajor ? labelTextMajor : labelTextMinor;
        ctx.fillText(label, 0, 0);
        ctx.restore();
      }
    }
  }

  ctx.restore();
}

function ContourVectorTileLayer({
  contours,
  baseLayer,
  opacity,
}: {
  contours: ContourLine[];
  baseLayer: BaseLayerType;
  opacity: number;
}) {
  const map = useMap();
  const projected = useMemo(() => projectContours(contours), [contours]);
  const isDarkBase = baseLayer === 'satellite' || baseLayer === 'hybrid';
  const alphaScale = Math.max(0.55, Math.min(1, opacity + 0.2));

  useEffect(() => {
    if (!map || projected.length === 0) return;

    const tileCssSize = 256;
    const dpr = Math.min(2, typeof window !== 'undefined' ? window.devicePixelRatio || 1 : 1);

    const mapType: google.maps.MapType = {
      name: 'Curvas de nivel vectoriales',
      alt: 'Curvas de nivel oficiales',
      projection: null,
      radius: 6378137,
      tileSize: new google.maps.Size(tileCssSize, tileCssSize),
      minZoom: 10,
      maxZoom: 21,
      getTile(coord, zoom, ownerDocument) {
        const canvas = ownerDocument.createElement('canvas');
        canvas.width = Math.round(tileCssSize * dpr);
        canvas.height = Math.round(tileCssSize * dpr);
        canvas.style.width = `${tileCssSize}px`;
        canvas.style.height = `${tileCssSize}px`;
        canvas.style.pointerEvents = 'none';

        if (!coord || zoom === undefined) return canvas;

        const n = 2 ** zoom;
        const wrappedX = ((coord.x % n) + n) % n;
        if (coord.y < 0 || coord.y >= n) return canvas;

        const scale = n * tileCssSize;
        const originPxX = wrappedX * tileCssSize;
        const originPxY = coord.y * tileCssSize;
        const marginPx = 20;
        const minMx = (originPxX - marginPx) / scale;
        const maxMx = (originPxX + tileCssSize + marginPx) / scale;
        const minMy = (originPxY - marginPx) / scale;
        const maxMy = (originPxY + tileCssSize + marginPx) / scale;

        const ctx = canvas.getContext('2d');
        if (!ctx) return canvas;
        ctx.scale(dpr, dpr);

        drawContoursInBox(
          ctx,
          projected,
          tileCssSize,
          tileCssSize,
          (mx, my) => [mx * scale - originPxX, my * scale - originPxY],
          minMx,
          maxMx,
          minMy,
          maxMy,
          isDarkBase,
          zoom,
          alphaScale,
        );

        return canvas;
      },
      releaseTile() {
        // Sin recursos externos que liberar
      },
    };

    map.overlayMapTypes.push(mapType);

    return () => {
      const overlays = map.overlayMapTypes;
      for (let i = overlays.getLength() - 1; i >= 0; i--) {
        if (overlays.getAt(i) === mapType) {
          overlays.removeAt(i);
          break;
        }
      }
    };
  }, [map, projected, isDarkBase, alphaScale]);

  return null;
}

function MapTypeSync({ baseLayer }: { baseLayer: BaseLayerType }) {
  const map = useMap();
  useEffect(() => {
    if (map) {
      map.setMapTypeId(baseLayer);
    }
  }, [map, baseLayer]);
  return null;
}

function HistoricalFloodPolylines({ event }: { event: HistoricalFloodEvent | null }) {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');

  useEffect(() => {
    if (!map || !mapsLib || !event || event.lines.length === 0) return;

    const created: google.maps.Polyline[] = [];
    for (const line of event.lines) {
      const path = line.map(([lat, lng]) => ({ lat, lng }));
      const halo = new mapsLib.Polyline({
        path,
        geodesic: false,
        strokeColor: '#ffffff',
        strokeOpacity: 0.78,
        strokeWeight: 4.5,
        clickable: false,
        zIndex: 19,
        map,
      });
      const stroke = new mapsLib.Polyline({
        path,
        geodesic: false,
        strokeColor: '#e11d48',
        strokeOpacity: 0.95,
        strokeWeight: 2.4,
        clickable: false,
        zIndex: 20,
        map,
      });
      created.push(halo, stroke);
    }

    return () => {
      for (const pl of created) {
        pl.setMap(null);
      }
    };
  }, [map, mapsLib, event]);

  return null;
}

function NeighborhoodPolygonHighlight({
  neighborhood,
}: {
  neighborhood: NeighborhoodSummary | null;
}) {
  const map = useMap();
  const mapsLib = useMapsLibrary('maps');

  useEffect(() => {
    if (!map || !mapsLib || !neighborhood || neighborhood.ring.length < 3) return;
    const polygon = new mapsLib.Polygon({
      paths: neighborhood.ring.map(([lat, lng]) => ({ lat, lng })),
      strokeColor: '#0284c7',
      strokeOpacity: 0.95,
      strokeWeight: 2.5,
      fillColor: '#38bdf8',
      fillOpacity: 0.14,
      clickable: false,
      zIndex: 18,
      map,
    });
    return () => {
      polygon.setMap(null);
    };
  }, [map, mapsLib, neighborhood]);

  return null;
}

function MapFocusController({
  target,
}: {
  target: { lat: number; lng: number; zoom: number; seq: number } | null;
}) {
  const map = useMap();
  useEffect(() => {
    if (!map || !target) return;
    map.panTo({ lat: target.lat, lng: target.lng });
    map.setZoom(target.zoom);
  }, [map, target]);
  return null;
}

function MapRecenterController({ trigger }: { trigger: number }) {
  const map = useMap();
  useEffect(() => {
    if (!map || trigger === 0) return;
    map.panTo(GUALEGUAYCHU_CENTER);
    map.setZoom(13);
  }, [map, trigger]);
  return null;
}

function pctBelowFromQuantiles(quantiles: number[], levelIgm: number): number {
  const n = quantiles.length;
  if (n === 0) return 0;
  if (levelIgm < quantiles[0]) return 0;
  if (levelIgm >= quantiles[n - 1]) return 100;
  let count = 0;
  for (let i = 0; i < n; i++) {
    if (quantiles[i] <= levelIgm) count++;
    else break;
  }
  return Math.round((count / n) * 100);
}

function OfflineTerrainFallback({
  grid,
  effectiveWaterLevel,
  showFlood,
  showRiskBuffer,
  showContours,
  contours,
  opacity,
}: {
  grid: ElevationGridResponse | null;
  effectiveWaterLevel: number;
  showFlood: boolean;
  showRiskBuffer: boolean;
  showContours: boolean;
  contours: ContourLine[];
  opacity: number;
}) {
  const contourCanvasRef = useRef<HTMLCanvasElement | null>(null);
  const projected = useMemo(() => projectContours(contours), [contours]);
  const dataUrl = useMemo(() => {
    if (!grid) return '';
    return buildOverlayDataUrl(grid, effectiveWaterLevel, showFlood, showRiskBuffer);
  }, [grid, effectiveWaterLevel, showFlood, showRiskBuffer]);

  useEffect(() => {
    const canvas = contourCanvasRef.current;
    if (!canvas) return;
    const width = canvas.clientWidth || 800;
    const height = canvas.clientHeight || 560;
    const dpr = Math.min(2, window.devicePixelRatio || 1);
    canvas.width = Math.round(width * dpr);
    canvas.height = Math.round(height * dpr);
    const ctx = canvas.getContext('2d');
    if (!ctx) return;
    ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    ctx.clearRect(0, 0, width, height);
    if (!showContours || projected.length === 0 || !grid) return;

    const [minMx, maxMy] = projectToMercator(grid.bounds.south, grid.bounds.west);
    const [maxMx, minMy] = projectToMercator(grid.bounds.north, grid.bounds.east);
    const spanX = maxMx - minMx || 1;
    const spanY = maxMy - minMy || 1;
    drawContoursInBox(
      ctx,
      projected,
      width,
      height,
      (mx, my) => [((mx - minMx) / spanX) * width, ((my - minMy) / spanY) * height],
      minMx,
      maxMx,
      minMy,
      maxMy,
      true,
      13,
      Math.max(0.55, Math.min(1, opacity + 0.2)),
    );
  }, [showContours, projected, grid, opacity]);

  return (
    <div className="relative h-full w-full bg-slate-900 flex items-center justify-center overflow-hidden">
      {dataUrl && (
        <img
          src={dataUrl}
          alt="Simulación topográfica de Gualeguaychú"
          referrerPolicy="no-referrer"
          className="h-full w-full object-cover"
          style={{ opacity }}
        />
      )}
      <canvas
        ref={contourCanvasRef}
        className="pointer-events-none absolute inset-0 h-full w-full"
      />
      <div className="absolute bottom-4 left-4 right-4 sm:right-auto max-w-sm rounded-lg bg-slate-950/90 border border-slate-700 px-3 py-2 text-xs text-slate-200">
        Visualizando capa topográfica local. El mapa satelital requiere una clave activa de Google Maps.
      </div>
    </div>
  );
}

export function FloodMap({
  currentHeight,
  grid,
  gridLoading,
  gridError,
  onRetryGrid,
  quotaExceeded,
  riverReadings = [],
  neighborhoods = [],
  facilities = [],
}: FloodMapProps) {
  const mapsApiKey = import.meta.env.VITE_GOOGLE_MAPS_API_KEY || '';
  const [simulatedHeight, setSimulatedHeight] = useState<number>(3.5);
  const [hasInitializedToLive, setHasInitializedToLive] = useState(false);
  const [baseLayer, setBaseLayer] = useState<BaseLayerType>('satellite');
  const [showFlood, setShowFlood] = useState(true);
  const [showRiskBuffer, setShowRiskBuffer] = useState(true);
  const [showContours, setShowContours] = useState(false);
  const [showLandmarks, setShowLandmarks] = useState(true);
  const [showFacilities, setShowFacilities] = useState(false);
  const [showHistorical, setShowHistorical] = useState(false);
  const [historicalEvents, setHistoricalEvents] = useState<HistoricalFloodEvent[]>([]);
  const [selectedHistoryYear, setSelectedHistoryYear] = useState<number | null>(null);
  const [contours, setContours] = useState<ContourLine[]>([]);
  const [contoursLoading, setContoursLoading] = useState(false);
  const [contoursError, setContoursError] = useState<string | null>(null);
  const [showNasaWater, setShowNasaWater] = useState(false);
  const [nasaSensor, setNasaSensor] = useState<NasaWaterSensor>('s1');
  const [nasaPasses, setNasaPasses] = useState<NasaWaterPass[]>([]);
  const [nasaRasterId, setNasaRasterId] = useState<string>('composite');
  const [nasaMaskUrl, setNasaMaskUrl] = useState<string | null>(null);
  const [nasaStats, setNasaStats] = useState<NasaWaterStats | null>(null);
  const [nasaLoading, setNasaLoading] = useState(false);
  const [nasaError, setNasaError] = useState<string | null>(null);
  const [showMethodology, setShowMethodology] = useState(false);
  const [opacity, setOpacity] = useState(0.72);
  const [selectedLandmark, setSelectedLandmark] = useState<ReferenceLandmark | null>(null);
  const [selectedFacility, setSelectedFacility] = useState<CriticalFacility | null>(null);
  const [selectedNeighborhoodName, setSelectedNeighborhoodName] = useState<string | null>(null);
  const [showAllNeighborhoods, setShowAllNeighborhoods] = useState(false);
  const [focusTarget, setFocusTarget] = useState<{
    lat: number;
    lng: number;
    zoom: number;
    seq: number;
  } | null>(null);
  const [inspectedPoint, setInspectedPoint] = useState<InspectedPoint | null>(null);
  const [recenterCount, setRecenterCount] = useState(0);

  useEffect(() => {
    if (!hasInitializedToLive && currentHeight !== null && Number.isFinite(currentHeight)) {
      setSimulatedHeight(Math.round(currentHeight * 20) / 20);
      setHasInitializedToLive(true);
    }
  }, [currentHeight, hasInitializedToLive]);

  useEffect(() => {
    fetch('/api/flood-history')
      .then((r) => r.json())
      .then((json: FloodHistoryResponse) => {
        if (json.success && Array.isArray(json.events) && json.events.length > 0) {
          setHistoricalEvents(json.events);
          setSelectedHistoryYear((prev) => prev ?? json.events[0].year);
        }
      })
      .catch(() => {});
  }, []);

  useEffect(() => {
    if (!showContours || contours.length > 0) return;
    const controller = new AbortController();
    setContoursLoading(true);
    setContoursError(null);
    fetch('/api/contours', { signal: controller.signal })
      .then((r) => r.json())
      .then((json: ContoursResponse) => {
        if (controller.signal.aborted) return;
        if (json.success && Array.isArray(json.contours) && json.contours.length > 0) {
          setContours(json.contours);
        } else {
          setContoursError(json.error || 'No se pudieron cargar las curvas de nivel.');
        }
      })
      .catch((err) => {
        if (controller.signal.aborted || err?.name === 'AbortError') return;
        setContoursError('Error de conexión al cargar curvas de nivel.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setContoursLoading(false);
      });
    return () => {
      controller.abort();
    };
  }, [showContours, contours.length]);

  useEffect(() => {
    if (!showNasaWater) return;
    const controller = new AbortController();
    fetch(`/api/nasa/water-passes?sensor=${nasaSensor}`, { signal: controller.signal })
      .then((r) => r.json())
      .then((json: NasaWaterPassesResponse) => {
        if (controller.signal.aborted) return;
        if (json.success && Array.isArray(json.passes)) {
          setNasaPasses(json.passes);
        } else {
          setNasaPasses([]);
        }
      })
      .catch((err) => {
        if (!controller.signal.aborted && err?.name !== 'AbortError') {
          setNasaPasses([]);
        }
      });
    return () => controller.abort();
  }, [showNasaWater, nasaSensor]);

  useEffect(() => {
    if (!showNasaWater) {
      setNasaMaskUrl((prev) => {
        if (prev) URL.revokeObjectURL(prev);
        return null;
      });
      setNasaStats(null);
      setNasaError(null);
      return;
    }

    const controller = new AbortController();
    let createdUrl: string | null = null;
    setNasaLoading(true);
    setNasaError(null);

    fetch(
      `/api/nasa/water-mask?sensor=${encodeURIComponent(nasaSensor)}&rasterId=${encodeURIComponent(nasaRasterId)}`,
      { signal: controller.signal },
    )
      .then(async (resp) => {
        if (!resp.ok) {
          throw new Error('No se pudo obtener la imagen satelital de NASA.');
        }
        const stats: NasaWaterStats = {
          openWaterPct: Number(resp.headers.get('X-Water-Open-Pct') || 0),
          vegWaterPct: Number(resp.headers.get('X-Water-Veg-Pct') || 0),
          partialWaterPct: Number(resp.headers.get('X-Water-Partial-Pct') || 0),
          cloudPct: Number(resp.headers.get('X-Water-Cloud-Pct') || 0),
          coveragePct: Number(resp.headers.get('X-Swath-Coverage-Pct') || 0),
        };
        const blob = await resp.blob();
        if (controller.signal.aborted) return;
        createdUrl = URL.createObjectURL(blob);
        setNasaStats(stats);
        setNasaMaskUrl((prev) => {
          if (prev) URL.revokeObjectURL(prev);
          return createdUrl;
        });
      })
      .catch((err) => {
        if (controller.signal.aborted || err?.name === 'AbortError') return;
        setNasaError(err instanceof Error ? err.message : 'Error consultando NASA OPERA.');
      })
      .finally(() => {
        if (!controller.signal.aborted) setNasaLoading(false);
      });

    return () => {
      controller.abort();
    };
  }, [showNasaWater, nasaSensor, nasaRasterId]);

  // Conversión geodésica oficial: el cero de la escala de Puerto Gualeguaychú está a -0,50 m IGM (-0,498 m IGM).
  const effectiveWaterLevel = simulatedHeight + PUERTO_LOCAL_ZERO_IGM_M;

  const activeHistoricalEvent = useMemo(() => {
    if (!showHistorical || selectedHistoryYear === null) return null;
    return historicalEvents.find((ev) => ev.year === selectedHistoryYear) || null;
  }, [showHistorical, selectedHistoryYear, historicalEvents]);

  const coverageStats = useMemo(() => {
    if (!grid || grid.elevations.length === 0) {
      return { floodedPct: 0, riskPct: 0 };
    }
    let flooded = 0;
    let risk = 0;
    for (const elev of grid.elevations) {
      const depth = effectiveWaterLevel - elev;
      if (depth >= 0) flooded++;
      else if (depth > -RISK_BUFFER_M) risk++;
    }
    const total = grid.elevations.length;
    return {
      floodedPct: Math.round((flooded / total) * 1000) / 10,
      riskPct: Math.round((risk / total) * 1000) / 10,
    };
  }, [grid, effectiveWaterLevel]);

  const activeMilestone = useMemo(() => {
    return OFFICIAL_MILESTONES.reduce<typeof OFFICIAL_MILESTONES[number] | null>((prev, curr) => {
      if (curr.altura <= simulatedHeight + 0.01 && (!prev || curr.altura > prev.altura)) {
        return curr;
      }
      return prev;
    }, null);
  }, [simulatedHeight]);

  const sourceLabel = useMemo(() => {
    if (!grid) return 'Cargando topografía...';
    if (grid.source === 'municipal-ign') return 'Curvas y mojones IGN · Mun. Gualeguaychú';
    if (grid.source === 'tessadem') return 'TessaDEM Elevation API';
    if (grid.source === 'mapzen-terrarium') return 'Mapzen Terrarium DEM (~30 m)';
    if (grid.source === 'opentopodata') return 'SRTM / OpenTopoData';
    if (grid.source === 'open-elevation') return 'Open-Elevation DEM';
    return 'Copernicus DEM';
  }, [grid]);

  const selectedNasaPass = useMemo(() => {
    if (nasaRasterId === 'composite') return null;
    return nasaPasses.find((p) => String(p.id) === nasaRasterId) ?? null;
  }, [nasaPasses, nasaRasterId]);

  const nasaDayRiverMatch = useMemo(() => {
    if (!selectedNasaPass || riverReadings.length === 0) return null;
    const sameDay = riverReadings.filter(
      (r) => r.fecha === selectedNasaPass.label && Number.isFinite(r.altura),
    );
    if (sameDay.length === 0) return null;
    const sum = sameDay.reduce((acc, r) => acc + r.altura, 0);
    const max = sameDay.reduce((acc, r) => Math.max(acc, r.altura), sameDay[0].altura);
    return {
      date: selectedNasaPass.label,
      avgHeight: sum / sameDay.length,
      maxHeight: max,
      count: sameDay.length,
    };
  }, [selectedNasaPass, riverReadings]);

  const neighborhoodImpacts = useMemo(() => {
    if (neighborhoods.length === 0) return [];
    return neighborhoods
      .map((n) => {
        const floodedPct = pctBelowFromQuantiles(n.quantilesIgm, effectiveWaterLevel);
        const totalRiskPct = pctBelowFromQuantiles(n.quantilesIgm, effectiveWaterLevel + RISK_BUFFER_M);
        const riskPct = Math.max(0, totalRiskPct - floodedPct);
        return {
          ...n,
          floodedPct,
          riskPct,
          affectedPct: floodedPct + riskPct,
        };
      })
      .sort((a, b) => b.floodedPct - a.floodedPct || b.riskPct - a.riskPct || a.displayName.localeCompare(b.displayName, 'es'));
  }, [neighborhoods, effectiveWaterLevel]);

  const selectedNeighborhood = useMemo(() => {
    if (!selectedNeighborhoodName) return null;
    return neighborhoods.find((n) => n.name === selectedNeighborhoodName) ?? null;
  }, [neighborhoods, selectedNeighborhoodName]);

  const visibleNeighborhoods = useMemo(() => {
    if (showAllNeighborhoods) return neighborhoodImpacts;
    const affected = neighborhoodImpacts.filter((n) => n.affectedPct > 0);
    return affected.length > 0 ? affected : neighborhoodImpacts.slice(0, 8);
  }, [neighborhoodImpacts, showAllNeighborhoods]);

  const affectedNeighborhoodCount = useMemo(
    () => neighborhoodImpacts.filter((n) => n.floodedPct > 0 || n.riskPct > 0).length,
    [neighborhoodImpacts],
  );

  const handleMapClick = async (event: MapMouseEvent) => {
    const latLng = event.detail.latLng;
    if (!latLng) return;
    const { lat, lng } = latLng;

    setSelectedLandmark(null);
    setSelectedFacility(null);
    setInspectedPoint({
      lat,
      lng,
      elevation: null,
      source: '',
      loading: true,
      error: null,
    });

    try {
      const resp = await fetch(
        `/api/elevation/point?lat=${encodeURIComponent(lat.toFixed(6))}&lng=${encodeURIComponent(lng.toFixed(6))}`,
      );
      const json = (await resp.json()) as ElevationPointResponse;
      if (!resp.ok || !json.success) {
        throw new Error(json.error || 'No se pudo consultar la cota.');
      }
      setInspectedPoint({
        lat,
        lng,
        elevation: json.elevation,
        source:
          json.source === 'tessadem'
            ? 'TessaDEM'
            : grid?.source === 'municipal-ign'
              ? 'Curvas oficiales IGN'
              : 'DEM real',
        loading: false,
        error: null,
      });
    } catch (err) {
      setInspectedPoint({
        lat,
        lng,
        elevation: null,
        source: '',
        loading: false,
        error: err instanceof Error ? err.message : 'Error al consultar elevación.',
      });
    }
  };

  const inspectedStatus = useMemo(() => {
    if (!inspectedPoint || inspectedPoint.elevation === null) return null;
    const diff = effectiveWaterLevel - inspectedPoint.elevation;
    if (diff >= 0) {
      return {
        label: 'Bajo agua',
        detail: `Lámina estimada: ${formatMeters(diff)}`,
        className: 'text-sky-700 dark:text-sky-300',
      };
    }
    if (diff > -RISK_BUFFER_M) {
      return {
        label: 'Zona de riesgo',
        detail: `A ${formatMeters(Math.abs(diff))} del nivel simulado`,
        className: 'text-amber-700 dark:text-amber-300',
      };
    }
    return {
      label: 'Terreno seco',
      detail: `${formatMeters(Math.abs(diff))} sobre el nivel simulado`,
      className: 'text-emerald-700 dark:text-emerald-300',
    };
  }, [inspectedPoint, effectiveWaterLevel]);

  return (
    <section id="mapa" className="scroll-mt-20 space-y-5">
      <div className="flex flex-col lg:flex-row lg:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-4">
        <div>
          <h2 className="text-xl font-semibold tracking-tight text-slate-900 dark:text-white">
            Simulador topográfico de crecidas
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-400 mt-1">
            Activá capas sobre la imagen satelital, ajustá la altura del río y hacé clic en cualquier punto para consultar su elevación.
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-1 p-1 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
          {BASE_LAYER_OPTIONS.map((layer) => (
            <button
              key={layer.id}
              type="button"
              onClick={() => setBaseLayer(layer.id)}
              className={`px-3 py-1.5 rounded-md text-xs font-medium whitespace-nowrap shrink-0 transition-colors cursor-pointer ${
                baseLayer === layer.id
                  ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                  : 'text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white'
              }`}
            >
              {layer.label}
            </button>
          ))}
        </div>
      </div>

      <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-stretch">
        {/* Panel lateral minimalista de simulación y capas */}
        <div className="xl:col-span-4 rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-5 flex flex-col gap-6">
          {/* Control de altura simulada */}
          <div className="space-y-3">
            <div className="flex items-baseline justify-between gap-2">
              <label htmlFor="sim-height-slider" className="text-sm font-medium text-slate-900 dark:text-white">
                Altura simulada (Puerto Local)
              </label>
              <span className="font-mono text-2xl font-bold tracking-tight text-sky-700 dark:text-sky-400 tabular-nums">
                {formatMeters(simulatedHeight)}
              </span>
            </div>

            <input
              id="sim-height-slider"
              type="range"
              min={0}
              max={7.5}
              step={0.05}
              value={simulatedHeight}
              onChange={(e) => setSimulatedHeight(Number(e.target.value))}
              className="hydro-slider w-full bg-slate-200 dark:bg-slate-700"
            />

            <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400 font-mono tabular-nums">
              <span>0,00 m</span>
              <span>3,80 m (evac.)</span>
              <span>7,50 m</span>
            </div>

            {currentHeight !== null && (
              <button
                type="button"
                onClick={() => setSimulatedHeight(Math.round(currentHeight * 20) / 20)}
                className="inline-flex items-center gap-1.5 text-xs font-medium text-sky-700 dark:text-sky-400 hover:underline cursor-pointer"
              >
                <RotateCcw className="w-3.5 h-3.5" />
                <span>Volver a la cota actual ({formatMeters(currentHeight)})</span>
              </button>
            )}

            <div className="flex flex-wrap gap-1.5 pt-1">
              {SIMULATION_PRESETS.map((preset) => {
                const active = Math.abs(simulatedHeight - preset.value) < 0.03;
                return (
                  <button
                    key={preset.value}
                    type="button"
                    onClick={() => setSimulatedHeight(preset.value)}
                    title={preset.note}
                    className={`px-2.5 py-1.5 rounded-md text-xs font-mono tabular-nums transition-colors cursor-pointer whitespace-nowrap shrink-0 border ${
                      active
                        ? 'bg-sky-700 text-white border-sky-700 dark:bg-sky-500 dark:text-slate-950 dark:border-sky-500 font-semibold'
                        : 'bg-slate-50 dark:bg-slate-950/60 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:border-sky-400'
                    }`}
                  >
                    {preset.label}
                  </button>
                );
              })}
            </div>

            {activeMilestone && (
              <p className="text-xs text-slate-600 dark:text-slate-400 leading-relaxed pt-1">
                <span className="font-mono font-semibold text-slate-900 dark:text-slate-200 tabular-nums">
                  {formatMeters(activeMilestone.altura)}:
                </span>{' '}
                {activeMilestone.evento}.
              </p>
            )}
          </div>

          {/* Capas activables */}
          <div className="border-t border-slate-200 dark:border-slate-800 pt-5 space-y-3">
            <div className="flex items-center gap-2 text-sm font-medium text-slate-900 dark:text-white">
              <Layers className="w-4 h-4 text-slate-500" />
              <span>Capas visibles</span>
            </div>

            <div className="space-y-2.5 text-sm">
              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <span className="text-slate-700 dark:text-slate-300 leading-snug">
                  Simulación de agua <span className="text-xs text-slate-500 dark:text-slate-400">(IGM / Mun.)</span>
                </span>
                <input
                  type="checkbox"
                  checked={showFlood}
                  onChange={(e) => setShowFlood(e.target.checked)}
                  className="w-4 h-4 accent-sky-700 dark:accent-sky-400 rounded cursor-pointer shrink-0"
                />
              </label>

              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <span className="text-slate-700 dark:text-slate-300 leading-snug">
                  Franja de riesgo +0,50 m <span className="text-xs text-slate-500 dark:text-slate-400">(estimada)</span>
                </span>
                <input
                  type="checkbox"
                  checked={showRiskBuffer}
                  onChange={(e) => setShowRiskBuffer(e.target.checked)}
                  className="w-4 h-4 accent-amber-600 rounded cursor-pointer shrink-0"
                />
              </label>

              <div className="space-y-1">
                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <span className="text-slate-700 dark:text-slate-300 leading-snug">
                    Curvas de nivel 1 m / 5 m{' '}
                    <span className="text-xs text-slate-500 dark:text-slate-400">(Mun. Gualeguaychú · IGN)</span>
                  </span>
                  <input
                    type="checkbox"
                    checked={showContours}
                    onChange={(e) => setShowContours(e.target.checked)}
                    className="w-4 h-4 accent-amber-500 rounded cursor-pointer shrink-0"
                  />
                </label>
                {showContours && contoursError && (
                  <p className="text-[11px] text-red-600 dark:text-red-400">{contoursError}</p>
                )}
                {showContours && !contoursError && contours.length > 0 && (
                  <p className="text-[11px] text-slate-500 dark:text-slate-400">
                    Trazado vectorial oficial (GeoServer). Acercá el mapa para leer las cotas.
                  </p>
                )}
              </div>

              <label className="flex items-center justify-between gap-3 cursor-pointer">
                <span className="text-slate-700 dark:text-slate-300 leading-snug">
                  Puertos y referencias <span className="text-xs text-slate-500 dark:text-slate-400">(Prefectura / IGN)</span>
                </span>
                <input
                  type="checkbox"
                  checked={showLandmarks}
                  onChange={(e) => setShowLandmarks(e.target.checked)}
                  className="w-4 h-4 accent-sky-700 dark:accent-sky-400 rounded cursor-pointer shrink-0"
                />
              </label>

              {facilities.length > 0 && (
                <label className="flex items-center justify-between gap-3 cursor-pointer">
                  <span className="text-slate-700 dark:text-slate-300 leading-snug">
                    Salud y bomberos <span className="text-xs text-slate-500 dark:text-slate-400">(IGN / SISA / Mun.)</span>
                  </span>
                  <input
                    type="checkbox"
                    checked={showFacilities}
                    onChange={(e) => setShowFacilities(e.target.checked)}
                    className="w-4 h-4 accent-emerald-600 rounded cursor-pointer shrink-0"
                  />
                </label>
              )}

              {historicalEvents.length > 0 && (
                <div className="space-y-2 pt-1">
                  <label className="flex items-center justify-between gap-3 cursor-pointer">
                    <span className="text-slate-700 dark:text-slate-300 leading-snug">
                      Líneas históricas <span className="text-xs text-slate-500 dark:text-slate-400">(Mun. Gualeguaychú)</span>
                    </span>
                    <input
                      type="checkbox"
                      checked={showHistorical}
                      onChange={(e) => setShowHistorical(e.target.checked)}
                      className="w-4 h-4 accent-rose-600 rounded cursor-pointer shrink-0"
                    />
                  </label>
                  {showHistorical && (
                    <div className="space-y-2 pl-0.5">
                      <div className="flex flex-wrap gap-1.5">
                        {historicalEvents.map((ev) => {
                          const active = selectedHistoryYear === ev.year;
                          return (
                            <button
                              key={ev.year}
                              type="button"
                              onClick={() => {
                                setSelectedHistoryYear(ev.year);
                                setSimulatedHeight(Math.round(ev.cota * 20) / 20);
                              }}
                              className={`px-2 py-1 rounded text-[11px] font-mono tabular-nums border cursor-pointer transition-colors ${
                                active
                                  ? 'bg-rose-600 text-white border-rose-600 font-semibold'
                                  : 'bg-slate-50 dark:bg-slate-950/60 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:border-rose-400'
                              }`}
                            >
                              {ev.year}
                            </button>
                          );
                        })}
                      </div>
                      {activeHistoricalEvent && (
                        <p className="text-[11px] text-slate-600 dark:text-slate-400 leading-snug">
                          Perímetro real registrado por la Municipalidad en{' '}
                          <span className="font-semibold text-rose-700 dark:text-rose-400">
                            {activeHistoricalEvent.year}
                          </span>{' '}
                          (cota {formatMeters(activeHistoricalEvent.cota)}).
                        </p>
                      )}
                    </div>
                  )}
                </div>
              )}

              {/* Agua real satelital NASA OPERA DSWx */}
              <div className="space-y-2 pt-1 border-t border-slate-100 dark:border-slate-800/80">
                <label className="flex items-center justify-between gap-3 cursor-pointer pt-1">
                  <span className="text-slate-700 dark:text-slate-300 leading-snug">
                    Agua real satelital <span className="text-xs text-slate-500 dark:text-slate-400">(NASA OPERA)</span>
                  </span>
                  <input
                    type="checkbox"
                    checked={showNasaWater}
                    onChange={(e) => setShowNasaWater(e.target.checked)}
                    className="w-4 h-4 accent-cyan-600 rounded cursor-pointer shrink-0"
                  />
                </label>

                {showNasaWater && (
                  <div className="space-y-2 pl-0.5">
                    <div className="flex gap-1 p-0.5 rounded-md bg-slate-100 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-[11px]">
                      <button
                        type="button"
                        onClick={() => {
                          setNasaSensor('s1');
                          setNasaRasterId('composite');
                        }}
                        className={`flex-1 px-2 py-1 rounded font-medium cursor-pointer transition-colors ${
                          nasaSensor === 's1'
                            ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        Radar (S1)
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          setNasaSensor('hls');
                          setNasaRasterId('composite');
                        }}
                        className={`flex-1 px-2 py-1 rounded font-medium cursor-pointer transition-colors ${
                          nasaSensor === 'hls'
                            ? 'bg-white dark:bg-slate-800 text-slate-900 dark:text-white shadow-xs'
                            : 'text-slate-600 dark:text-slate-400'
                        }`}
                      >
                        Óptico (HLS)
                      </button>
                    </div>

                    <div className="flex flex-wrap gap-1">
                      <button
                        type="button"
                        onClick={() => setNasaRasterId('composite')}
                        className={`px-2 py-1 rounded text-[11px] font-medium border cursor-pointer transition-colors ${
                          nasaRasterId === 'composite'
                            ? 'bg-cyan-700 text-white border-cyan-700'
                            : 'bg-slate-50 dark:bg-slate-950/60 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:border-cyan-500'
                        }`}
                      >
                        Mosaico
                      </button>
                      {nasaPasses.slice(0, 5).map((p) => {
                        const active = nasaRasterId === String(p.id);
                        const cloudNote =
                          typeof p.cloudPct === 'number' ? ` · ${Math.round(p.cloudPct)}% nubes` : '';
                        return (
                          <button
                            key={p.id}
                            type="button"
                            title={`${p.label} · ${p.spacecraft}${cloudNote}`}
                            onClick={() => setNasaRasterId(String(p.id))}
                            className={`px-2 py-1 rounded text-[11px] font-mono tabular-nums border cursor-pointer transition-colors ${
                              active
                                ? 'bg-cyan-700 text-white border-cyan-700 font-semibold'
                                : 'bg-slate-50 dark:bg-slate-950/60 text-slate-700 dark:text-slate-300 border-slate-200 dark:border-slate-800 hover:border-cyan-500'
                            }`}
                          >
                            {p.label.slice(0, 5)}
                          </button>
                        );
                      })}
                    </div>

                    {nasaDayRiverMatch && (
                      <div className="rounded-lg bg-cyan-50/80 dark:bg-cyan-950/30 border border-cyan-200 dark:border-cyan-800/70 px-2.5 py-2 space-y-1.5 text-[11px]">
                        <div className="text-slate-700 dark:text-slate-200 leading-snug">
                          El <span className="font-mono font-semibold">{nasaDayRiverMatch.date}</span> el Puerto Local marcó{' '}
                          <span className="font-mono font-bold text-cyan-800 dark:text-cyan-300 tabular-nums">
                            {formatMeters(nasaDayRiverMatch.maxHeight)}
                          </span>{' '}
                          (máx. del día, prom. {formatMeters(nasaDayRiverMatch.avgHeight)}).
                        </div>
                        <button
                          type="button"
                          onClick={() => setSimulatedHeight(Math.round(nasaDayRiverMatch.maxHeight * 20) / 20)}
                          className="font-semibold text-cyan-800 dark:text-cyan-300 hover:underline cursor-pointer"
                        >
                          Simular esa cota para comparar →
                        </button>
                      </div>
                    )}

                    {nasaError ? (
                      <p className="text-[11px] text-red-600 dark:text-red-400">{nasaError}</p>
                    ) : nasaStats ? (
                      <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug font-mono tabular-nums">
                        Agua: {nasaStats.openWaterPct.toFixed(1).replace('.', ',')}%
                        {nasaStats.vegWaterPct > 0
                          ? ` · Veg. in.: ${nasaStats.vegWaterPct.toFixed(1).replace('.', ',')}%`
                          : ''}
                        {nasaStats.partialWaterPct > 0
                          ? ` · Parcial: ${nasaStats.partialWaterPct.toFixed(1).replace('.', ',')}%`
                          : ''}
                        {nasaStats.cloudPct > 0
                          ? ` · Nubes: ${nasaStats.cloudPct.toFixed(1).replace('.', ',')}%`
                          : ''}
                        {nasaStats.coveragePct < 98
                          ? ` · Órbita: ${nasaStats.coveragePct.toFixed(0)}%`
                          : ''}
                      </p>
                    ) : null}
                    <p className="text-[11px] text-slate-500 dark:text-slate-400 leading-snug">
                      {nasaSensor === 's1'
                        ? 'Sentinel-1 radar (NASA OPERA DSWx-S1): ve agua incluso con nubes o lluvia (30 m).'
                        : 'Landsat-8/9 y Sentinel-2 (NASA OPERA DSWx-HLS, 30 m): prioriza días despejados.'}
                    </p>
                  </div>
                )}
              </div>
            </div>

            <div className="pt-2 space-y-1.5">
              <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-400">
                <label htmlFor="opacity-slider">Opacidad de capas</label>
                <span className="font-mono tabular-nums">{Math.round(opacity * 100)}%</span>
              </div>
              <input
                id="opacity-slider"
                type="range"
                min={0.2}
                max={0.92}
                step={0.04}
                value={opacity}
                onChange={(e) => setOpacity(Number(e.target.value))}
                className="hydro-slider w-full bg-slate-200 dark:bg-slate-700"
              />
            </div>
          </div>

          {/* Referencia topográfica calibrada automáticamente */}
          <div className="border-t border-slate-200 dark:border-slate-800 pt-4 space-y-2 text-xs text-slate-600 dark:text-slate-400">
            <div className="flex items-center justify-between gap-2">
              <span>Nivel en terreno (cota IGN)</span>
              <span className="font-mono font-semibold text-slate-900 dark:text-white tabular-nums">
                {formatMeters(effectiveWaterLevel)}
              </span>
            </div>
            <div className="text-[11px] text-slate-500 dark:text-slate-400 leading-relaxed">
              Fuente: <span className="font-medium text-slate-700 dark:text-slate-300">{sourceLabel}</span>.
            </div>
            <button
              type="button"
              onClick={() => setShowMethodology((v) => !v)}
              className="inline-flex items-center gap-1 text-[11px] font-medium text-sky-700 dark:text-sky-400 hover:underline cursor-pointer"
            >
              <Info className="w-3 h-3" />
              <span>{showMethodology ? 'Ocultar cómo se calcula' : '¿Cómo se calcula?'}</span>
            </button>
            {showMethodology && (
              <div className="rounded-lg bg-slate-50 dark:bg-slate-950/70 border border-slate-200 dark:border-slate-800 p-3 text-[11px] leading-relaxed space-y-1.5 text-slate-600 dark:text-slate-300">
                <p>
                  La regla del Puerto Local mide el agua desde su propio cero (ubicado a{' '}
                  <span className="font-mono font-medium">−0,50 m IGM</span> según nivelación oficial). El mapa convierte esa altura automáticamente a cotas reales del terreno.
                </p>
                {grid?.calibration && (
                  <p>
                    Modelo armado con{' '}
                    <span className="font-mono font-medium">
                      {grid.calibration.contourCount.toLocaleString('es-AR')}
                    </span>{' '}
                    curvas de nivel y{' '}
                    <span className="font-mono font-medium">{grid.calibration.benchmarkCount}</span> mojones IGM de la Municipalidad de Gualeguaychú
                    {grid.calibration.maeM !== null
                      ? ` (error medio ±${grid.calibration.maeM.toFixed(2).replace('.', ',')} m).`
                      : '.'}
                  </p>
                )}
                <p className="text-slate-500 dark:text-slate-400">
                  Simulación orientativa. El agua real también depende de lluvias, viento (sudestada), desagües y defensas; seguí siempre las indicaciones de Defensa Civil (103).
                </p>
              </div>
            )}
          </div>

          {/* Resumen numérico del área */}
          <div className="border-t border-slate-200 dark:border-slate-800 pt-4 mt-auto grid grid-cols-2 gap-4">
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">Bajo agua</div>
              <div className="text-xl font-bold font-mono text-sky-700 dark:text-sky-400 tabular-nums mt-0.5">
                {coverageStats.floodedPct.toFixed(1).replace('.', ',')}%
              </div>
            </div>
            <div>
              <div className="text-xs text-slate-500 dark:text-slate-400">En riesgo (+0,5 m)</div>
              <div className="text-xl font-bold font-mono text-amber-700 dark:text-amber-400 tabular-nums mt-0.5">
                {coverageStats.riskPct.toFixed(1).replace('.', ',')}%
              </div>
            </div>
          </div>
        </div>

        {/* Mapa principal */}
        <div className="xl:col-span-8 flex flex-col gap-3">
          <div className="relative h-[500px] lg:h-[600px] w-full rounded-xl overflow-hidden border border-slate-200 dark:border-slate-800 bg-slate-100 dark:bg-slate-900">
            {mapsApiKey && !quotaExceeded ? (
              <APIProvider apiKey={mapsApiKey} language="es" region="AR">
                <GoogleMap
                  mapId="DEMO_MAP_ID"
                  internalUsageAttributionIds={['gmp_mcp_codeassist_v1_aistudio']}
                  defaultCenter={GUALEGUAYCHU_CENTER}
                  defaultZoom={13}
                  mapTypeId={baseLayer}
                  gestureHandling="greedy"
                  mapTypeControl={false}
                  streetViewControl={false}
                  fullscreenControl
                  onClick={handleMapClick}
                  style={{ width: '100%', height: '100%' }}
                >
                  <MapTypeSync baseLayer={baseLayer} />
                  <MapRecenterController trigger={recenterCount} />
                  <MapFocusController target={focusTarget} />
                  <NeighborhoodPolygonHighlight neighborhood={selectedNeighborhood} />

                  {grid && (
                    <TerrainGroundOverlay
                      grid={grid}
                      effectiveWaterLevel={effectiveWaterLevel}
                      showFlood={showFlood}
                      showRiskBuffer={showRiskBuffer}
                      opacity={opacity}
                    />
                  )}

                  {showNasaWater && nasaMaskUrl && (
                    <NasaWaterGroundOverlay url={nasaMaskUrl} opacity={opacity} />
                  )}

                  {showContours && contours.length > 0 && (
                    <ContourVectorTileLayer
                      contours={contours}
                      baseLayer={baseLayer}
                      opacity={opacity}
                    />
                  )}

                  <HistoricalFloodPolylines event={activeHistoricalEvent} />

                  {showLandmarks &&
                    REFERENCE_LANDMARKS.map((lm) => (
                      <AdvancedMarker
                        key={lm.id}
                        position={{ lat: lm.lat, lng: lm.lng }}
                        title={lm.name}
                        onClick={() => {
                          setInspectedPoint(null);
                          setSelectedFacility(null);
                          setSelectedLandmark(lm);
                        }}
                      >
                        <div
                          className={`px-2 py-1 rounded-md text-[11px] font-semibold shadow-sm border whitespace-nowrap ${
                            lm.kind === 'puerto'
                              ? 'bg-slate-900 text-white border-white/70'
                              : 'bg-white text-slate-900 border-slate-300'
                          }`}
                        >
                          {lm.shortLabel}
                        </div>
                      </AdvancedMarker>
                    ))}

                  {showFacilities &&
                    facilities.map((fac) => {
                      const flooded =
                        fac.elevationIgm !== null && fac.elevationIgm <= effectiveWaterLevel;
                      const atRisk =
                        !flooded &&
                        fac.elevationIgm !== null &&
                        fac.elevationIgm <= effectiveWaterLevel + RISK_BUFFER_M;
                      const badgeColor = flooded
                        ? 'bg-sky-700 text-white border-white'
                        : atRisk
                          ? 'bg-amber-500 text-slate-950 border-white'
                          : fac.kind === 'bomberos'
                            ? 'bg-red-600 text-white border-white'
                            : 'bg-emerald-600 text-white border-white';
                      return (
                        <AdvancedMarker
                          key={fac.id}
                          position={{ lat: fac.lat, lng: fac.lng }}
                          title={fac.name}
                          onClick={() => {
                            setInspectedPoint(null);
                            setSelectedLandmark(null);
                            setSelectedFacility(fac);
                          }}
                        >
                          <div
                            className={`w-6 h-6 rounded-full border-2 shadow-md flex items-center justify-center ${badgeColor}`}
                          >
                            {fac.kind === 'bomberos' ? (
                              <Flame className="w-3.5 h-3.5" />
                            ) : (
                              <Hospital className="w-3.5 h-3.5" />
                            )}
                          </div>
                        </AdvancedMarker>
                      );
                    })}

                  {inspectedPoint && (
                    <AdvancedMarker position={{ lat: inspectedPoint.lat, lng: inspectedPoint.lng }}>
                      <div className="w-5 h-5 rounded-full bg-rose-600 border-2 border-white shadow-md flex items-center justify-center">
                        <Crosshair className="w-3 h-3 text-white" />
                      </div>
                    </AdvancedMarker>
                  )}

                  {selectedLandmark && (
                    <InfoWindow
                      position={{ lat: selectedLandmark.lat, lng: selectedLandmark.lng }}
                      onCloseClick={() => setSelectedLandmark(null)}
                    >
                      <div className="text-slate-900 max-w-[230px] p-0.5 space-y-1">
                        <div className="text-sm font-bold">{selectedLandmark.name}</div>
                        <div className="text-xs text-slate-600 leading-snug">
                          {selectedLandmark.description}
                        </div>
                        <div className="text-xs font-mono text-sky-800 pt-0.5">
                          Cota crítica: {formatMeters(selectedLandmark.criticalHeight)}
                        </div>
                      </div>
                    </InfoWindow>
                  )}

                  {selectedFacility && (
                    <InfoWindow
                      position={{ lat: selectedFacility.lat, lng: selectedFacility.lng }}
                      onCloseClick={() => setSelectedFacility(null)}
                    >
                      <div className="text-slate-900 max-w-[240px] p-0.5 space-y-1">
                        <div className="text-[10px] font-semibold uppercase tracking-wide text-slate-500">
                          {selectedFacility.kind === 'bomberos' ? 'Bomberos' : 'Centro de salud'} ·{' '}
                          {selectedFacility.sourceLabel}
                        </div>
                        <div className="text-sm font-bold leading-tight">{selectedFacility.name}</div>
                        {selectedFacility.address && (
                          <div className="text-xs text-slate-600">{selectedFacility.address}</div>
                        )}
                        {selectedFacility.elevationIgm !== null && (
                          <div className="text-xs font-mono pt-0.5 space-y-0.5">
                            <div>Cota terreno: {formatMeters(selectedFacility.elevationIgm)} IGM</div>
                            <div
                              className={
                                selectedFacility.elevationIgm <= effectiveWaterLevel
                                  ? 'text-sky-700 font-semibold'
                                  : selectedFacility.elevationIgm <=
                                      effectiveWaterLevel + RISK_BUFFER_M
                                    ? 'text-amber-700 font-semibold'
                                    : 'text-emerald-700 font-semibold'
                              }
                            >
                              {selectedFacility.elevationIgm <= effectiveWaterLevel
                                ? 'Bajo agua en esta simulación'
                                : selectedFacility.elevationIgm <=
                                    effectiveWaterLevel + RISK_BUFFER_M
                                  ? 'Cercano al nivel simulado (+0,5 m)'
                                  : 'En zona alta / fuera del agua'}
                            </div>
                          </div>
                        )}
                      </div>
                    </InfoWindow>
                  )}
                </GoogleMap>
              </APIProvider>
            ) : (
              <OfflineTerrainFallback
                grid={grid}
                effectiveWaterLevel={effectiveWaterLevel}
                showFlood={showFlood}
                showRiskBuffer={showRiskBuffer}
                showContours={showContours}
                contours={contours}
                opacity={opacity}
              />
            )}

            {/* Botón centrar */}
            {mapsApiKey && !quotaExceeded && (
              <button
                type="button"
                onClick={() => setRecenterCount((c) => c + 1)}
                title="Centrar en Gualeguaychú"
                className="absolute top-3 left-3 z-10 inline-flex items-center gap-1.5 px-3 py-2 rounded-lg bg-white/95 dark:bg-slate-900/95 text-slate-800 dark:text-slate-100 border border-slate-200 dark:border-slate-700 text-xs font-medium shadow-sm hover:bg-white dark:hover:bg-slate-800 cursor-pointer"
              >
                <LocateFixed className="w-3.5 h-3.5" />
                <span>Centrar</span>
              </button>
            )}

            {/* Estado de carga de topografía */}
            {gridLoading && !grid && (
              <div className="absolute top-3 right-3 z-10 rounded-lg bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs text-slate-700 dark:text-slate-200 shadow-sm">
                Cargando relieve real de Gualeguaychú...
              </div>
            )}

            {showContours && contoursLoading && contours.length === 0 && (
              <div className="absolute top-3 right-3 z-10 rounded-lg bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs text-slate-700 dark:text-slate-200 shadow-sm">
                Cargando curvas de nivel oficiales...
              </div>
            )}

            {showNasaWater && nasaLoading && (
              <div className="absolute top-3 right-3 z-10 rounded-lg bg-white/95 dark:bg-slate-900/95 border border-slate-200 dark:border-slate-700 px-3 py-2 text-xs text-slate-700 dark:text-slate-200 shadow-sm">
                Descargando agua satelital NASA OPERA...
              </div>
            )}

            {gridError && !gridLoading && (
              <div className="absolute top-3 right-3 z-10 rounded-lg bg-white/95 dark:bg-slate-900/95 border border-red-300 dark:border-red-800 px-3 py-2 text-xs text-red-700 dark:text-red-300 shadow-sm flex items-center gap-2">
                <span>{gridError}</span>
                <button type="button" onClick={onRetryGrid} className="underline font-semibold cursor-pointer">
                  Reintentar
                </button>
              </div>
            )}

            {/* Tarjeta de punto inspeccionado */}
            {inspectedPoint && (
              <div className="absolute bottom-3 left-3 right-3 sm:right-auto sm:min-w-[290px] z-10 rounded-lg bg-white/96 dark:bg-slate-950/95 border border-slate-200 dark:border-slate-700 p-3.5 shadow-md text-xs">
                <div className="flex items-start justify-between gap-3">
                  <div>
                    <div className="font-semibold text-slate-900 dark:text-white">Punto seleccionado</div>
                    <div className="font-mono text-[11px] text-slate-500 dark:text-slate-400 tabular-nums mt-0.5">
                      {inspectedPoint.lat.toFixed(5)}, {inspectedPoint.lng.toFixed(5)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => setInspectedPoint(null)}
                    className="text-slate-500 hover:text-slate-900 dark:hover:text-white font-medium cursor-pointer"
                  >
                    Cerrar
                  </button>
                </div>

                {inspectedPoint.loading ? (
                  <p className="mt-2 text-slate-600 dark:text-slate-300">Consultando elevación real...</p>
                ) : inspectedPoint.error ? (
                  <p className="mt-2 text-red-700 dark:text-red-400">{inspectedPoint.error}</p>
                ) : (
                  <div className="mt-2.5 pt-2 border-t border-slate-200 dark:border-slate-800 space-y-1">
                    <div className="flex items-center justify-between gap-4">
                      <span className="text-slate-600 dark:text-slate-400">Cota del terreno</span>
                      <span className="font-mono font-bold text-slate-900 dark:text-white tabular-nums">
                        {formatMeters(inspectedPoint.elevation)} IGM
                      </span>
                    </div>
                    {inspectedPoint.elevation !== null && (
                      <div className="flex items-center justify-between gap-4">
                        <span className="text-slate-600 dark:text-slate-400">Se anega desde</span>
                        <span className="font-mono font-semibold text-slate-900 dark:text-white tabular-nums">
                          {formatMeters(Math.max(0, inspectedPoint.elevation - PUERTO_LOCAL_ZERO_IGM_M))} (Puerto)
                        </span>
                      </div>
                    )}
                    {inspectedStatus && (
                      <div className="flex items-center justify-between gap-4 pt-1">
                        <span className={`font-semibold ${inspectedStatus.className}`}>
                          {inspectedStatus.label}
                        </span>
                        <span className="font-mono text-slate-600 dark:text-slate-300 tabular-nums">
                          {inspectedStatus.detail}
                        </span>
                      </div>
                    )}
                  </div>
                )}
              </div>
            )}
          </div>

          {/* Leyenda simple */}
          <div className="flex flex-wrap items-center justify-between gap-3 text-xs text-slate-600 dark:text-slate-400 px-1">
            <div className="flex flex-wrap items-center gap-x-4 gap-y-1.5">
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-xs bg-sky-400 inline-block" />
                &lt; 0,6 m
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-xs bg-sky-600 inline-block" />
                0,6 – 1,5 m
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-xs bg-sky-800 inline-block" />
                1,5 – 2,8 m
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-xs bg-blue-950 inline-block" />
                &gt; 2,8 m
              </span>
              <span className="inline-flex items-center gap-1.5">
                <span className="w-3 h-3 rounded-xs bg-amber-500 inline-block" />
                Riesgo (+0,5 m)
              </span>
              {showContours && (
                <>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-4 h-0.5 bg-slate-400 dark:bg-slate-200 inline-block rounded-full" />
                    Curva 1 m
                  </span>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-4 h-[3px] bg-amber-600 dark:bg-amber-200 inline-block rounded-full" />
                    Maestra 5 m
                  </span>
                </>
              )}
              {showNasaWater && (
                <>
                  <span className="inline-flex items-center gap-1.5">
                    <span className="w-3 h-3 rounded-xs bg-cyan-500 inline-block" />
                    Agua real (NASA)
                  </span>
                  {nasaSensor === 's1' ? (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-3 h-3 rounded-xs bg-emerald-500 inline-block" />
                      Veg. inundada
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1.5">
                      <span className="w-3 h-3 rounded-xs bg-teal-400 inline-block" />
                      Agua parcial
                    </span>
                  )}
                </>
              )}
              {showFacilities && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-2.5 h-2.5 rounded-full bg-emerald-600 inline-block" />
                  Salud / Bomberos (IGN / SISA / Mun.)
                </span>
              )}
              {showHistorical && activeHistoricalEvent && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="w-3.5 h-1 rounded-xs bg-rose-600 inline-block" />
                  Línea real {activeHistoricalEvent.year} (Mun.)
                </span>
              )}
            </div>
            <span className="text-[11px] text-slate-500 dark:text-slate-400">
              Fuentes: Mun. Gualeguaychú (GeoServer) · IGN · Prefectura · NASA · Open-Meteo · GloFAS
            </span>
          </div>
        </div>
      </div>

      {/* Panel en vivo de barrios afectados a la cota simulada */}
      {neighborhoodImpacts.length > 0 && (
        <div className="rounded-xl border border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900/60 p-5 space-y-4">
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-2">
            <div>
              <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
                Barrios afectados a {formatMeters(simulatedHeight)}{' '}
                <span className="font-normal text-slate-500 dark:text-slate-400">
                  (Mun. Gualeguaychú · estimación topográfica)
                </span>
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                {affectedNeighborhoodCount > 0
                  ? `${affectedNeighborhoodCount} de ${neighborhoodImpacts.length} barrios presentan área bajo agua o en franja de riesgo (+0,50 m). Hacé clic en un barrio para ubicarlo en el mapa.`
                  : `Sin barrios con área significativa bajo agua o riesgo inmediato a ${formatMeters(simulatedHeight)}.`}
              </p>
            </div>
            <div className="flex items-center gap-3 self-start sm:self-auto shrink-0">
              {selectedNeighborhoodName && (
                <button
                  type="button"
                  onClick={() => setSelectedNeighborhoodName(null)}
                  className="text-xs font-medium text-slate-600 dark:text-slate-400 hover:text-slate-900 dark:hover:text-white underline cursor-pointer"
                >
                  Quitar resaltado
                </button>
              )}
              <button
                type="button"
                onClick={() => setShowAllNeighborhoods((v) => !v)}
                className="text-xs font-medium text-sky-700 dark:text-sky-400 hover:underline cursor-pointer whitespace-nowrap"
              >
                {showAllNeighborhoods ? 'Ver solo afectados' : `Ver los ${neighborhoodImpacts.length} barrios`}
              </button>
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-4 gap-2.5">
            {visibleNeighborhoods.map((b) => {
              const selected = selectedNeighborhoodName === b.name;
              const severe = b.floodedPct >= 15;
              const moderate = b.floodedPct > 0 || b.riskPct > 0;
              return (
                <button
                  key={b.name}
                  type="button"
                  onClick={() => {
                    if (selected) {
                      setSelectedNeighborhoodName(null);
                      return;
                    }
                    setSelectedNeighborhoodName(b.name);
                    setFocusTarget((prev) => ({
                      lat: b.centerLat,
                      lng: b.centerLng,
                      zoom: 14,
                      seq: (prev?.seq ?? 0) + 1,
                    }));
                  }}
                  className={`text-left rounded-lg border px-3 py-2.5 transition-colors cursor-pointer space-y-1.5 ${
                    selected
                      ? 'border-sky-600 bg-sky-50 dark:bg-sky-950/40 dark:border-sky-400'
                      : severe
                        ? 'border-sky-200 dark:border-sky-800/70 bg-white dark:bg-slate-950/40 hover:border-sky-400'
                        : moderate
                          ? 'border-amber-200 dark:border-amber-800/60 bg-white dark:bg-slate-950/40 hover:border-amber-400'
                          : 'border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/20 hover:border-slate-400'
                  }`}
                >
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs font-semibold text-slate-900 dark:text-slate-100 truncate">
                      {b.displayName}
                    </span>
                    <span className="font-mono text-[11px] font-bold tabular-nums text-sky-700 dark:text-sky-400 shrink-0">
                      {b.floodedPct}%
                    </span>
                  </div>
                  <div className="h-1.5 w-full rounded-full bg-slate-200 dark:bg-slate-800 overflow-hidden flex">
                    {b.floodedPct > 0 && (
                      <div
                        className="h-full bg-sky-600 dark:bg-sky-400"
                        style={{ width: `${Math.min(100, b.floodedPct)}%` }}
                      />
                    )}
                    {b.riskPct > 0 && (
                      <div
                        className="h-full bg-amber-500"
                        style={{ width: `${Math.min(100 - b.floodedPct, b.riskPct)}%` }}
                      />
                    )}
                  </div>
                  <div className="flex items-center justify-between text-[11px] font-mono text-slate-500 dark:text-slate-400 tabular-nums">
                    <span>Bajo agua: {b.floodedPct}%</span>
                    <span>Riesgo: {b.riskPct}%</span>
                  </div>
                </button>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}
