export type RiverPort = 'Puerto Local' | 'Puerto Boca';

export type RiverStatus = 'normal' | 'alerta' | 'evacuacion';

export type RiverTrend = 'Crece' | 'Baja' | 'Estacionario';

export interface RiverReading {
  fecha: string;
  hora: string;
  label: string;
  timestamp: number;
  altura: number;
  alturaBoca: number | null;
  diffLocal: number;
  diffBoca: number;
  tendencia: RiverTrend;
  tendenciaBoca: RiverTrend;
  estado: RiverStatus;
  estadoBoca: RiverStatus;
}

export interface RiverApiResponse {
  success: boolean;
  source: 'gualeguaychu.gov.ar' | 'google-sheets' | 'google-sheets+live' | 'bd-rio+live' | 'bd-rio' | 'cache';
  updatedAt: string;
  historyStart?: string;
  historyEnd?: string;
  totalCount?: number;
  latest: RiverReading | null;
  readings: RiverReading[];
  error?: string;
}

export interface FloodMilestone {
  altura: number;
  evento: string;
  tipo: 'observacion' | 'alerta' | 'evacuacion' | 'historica';
  puerto?: RiverPort;
  year?: number;
  folderUrl?: string;
}

export interface CommunityInfoItem {
  novedad: string;
  tipo: string;
  enlace: string;
  celular: string;
  mail: string;
  entidad: string;
  masInformacion: string;
}

export interface NewsItem {
  id: string;
  title: string;
  link: string;
  source: string;
  pubDate: string;
  displayDate: string;
  hoursAgo: number;
  description: string;
  tag: 'Río y Cota' | 'Inundación' | 'Ayuda Solidaria' | 'Defensa Civil';
}

export interface ElevationGridResponse {
  success: boolean;
  source: 'municipal-ign' | 'tessadem' | 'mapzen-terrarium' | 'opentopodata' | 'open-elevation' | 'open-meteo';
  bounds: {
    south: number;
    west: number;
    north: number;
    east: number;
  };
  rows: number;
  cols: number;
  elevations: number[]; // row-major from south to north, west to east (m IGM / s.n.m.)
  minElevation: number;
  maxElevation: number;
  fetchedAt: string;
  cached: boolean;
  calibration?: {
    datumOffsetM: number; // Puerto Local zero in m IGM (-0.50 m)
    contourCount: number;
    benchmarkCount: number;
    medianErrorM: number | null;
    maeM: number | null;
  };
  error?: string;
}

export interface ElevationPointResponse {
  success: boolean;
  source: 'municipal-ign' | 'tessadem' | 'mapzen-terrarium' | 'opentopodata' | 'open-elevation' | 'open-meteo' | 'grid';
  lat: number;
  lng: number;
  elevation: number;
  error?: string;
}

export interface HistoricalFloodEvent {
  year: number;
  cota: number;
  label: string;
  lines: Array<Array<[number, number]>>; // [lat, lng][]
}

export interface FloodHistoryResponse {
  success: boolean;
  source: 'geo.gualeguaychu.gov.ar' | 'cache';
  updatedAt: string;
  events: HistoricalFloodEvent[];
  error?: string;
}

export interface ContourLine {
  z: number; // Elevación en metros IGM
  major: boolean; // Curva maestra (5 m)
  depression?: boolean;
  pts: Array<[number, number]>; // [lat, lng][]
}

export interface ContoursResponse {
  success: boolean;
  source: 'geo.gualeguaychu.gov.ar' | 'cache';
  updatedAt: string;
  count: number;
  pointCount: number;
  contours: ContourLine[];
  error?: string;
}

export type NasaWaterSensor = 's1' | 'hls';

export interface NasaWaterPass {
  id: number;
  sensor: NasaWaterSensor;
  dateIso: string; // YYYY-MM-DD
  label: string; // DD/MM/YYYY
  spacecraft: string;
  tileId: string;
  cloudPct?: number;
  isComposite?: boolean;
}

export interface NasaWaterPassesResponse {
  success: boolean;
  sensor: NasaWaterSensor;
  updatedAt: string;
  passes: NasaWaterPass[];
  error?: string;
}

export interface SwotObservation {
  timeIso: string;
  dateLabel: string; // DD/MM
  fullDateLabel: string; // DD/MM/YYYY HH:mm hs
  wse: number; // metros (geoide EGM2008)
  width: number; // metros
  slope: number | null;
}

export interface SwotReachSummary {
  reachId: string;
  label: string;
  shortLabel: string;
  lat: number;
  lng: number;
  latestWse: number | null;
  prevWse: number | null;
  diffWse: number;
  latestWidth: number | null;
  latestDate: string | null;
  observations: SwotObservation[];
}

export interface SwotResponse {
  success: boolean;
  source: 'nasa-swot-hydrocron' | 'cache';
  updatedAt: string;
  datumNote: string;
  reaches: SwotReachSummary[];
  error?: string;
}

export interface WeatherForecastPoint {
  timeIso: string;
  label: string;
  precipMm: number;
  windSpeedKmh: number;
  windDirDeg: number;
  isSudestada: boolean;
}

export interface FloodDischargePoint {
  dateIso: string;
  label: string; // DD/MM
  discharge: number; // m3/s
  isForecast: boolean;
}

export interface WeatherFloodResponse {
  success: boolean;
  updatedAt: string;
  current: {
    tempC: number | null;
    precipMm: number | null;
    windSpeedKmh: number | null;
    windGustsKmh: number | null;
    windDirDeg: number | null;
    windCompass: string;
    pressureHpa: number | null;
    sudestadaNow: boolean;
  };
  rain: {
    past72hMm: number;
    next72hMm: number;
    saturated: boolean;
  };
  sudestadaForecast: {
    activeInNext72h: boolean;
    hoursCount: number;
    peakGustKmh: number;
    peakDirDeg: number;
    peakCompass: string;
    firstLabel: string | null;
  };
  discharge: {
    source: string;
    trend: 'sube' | 'baja' | 'estable';
    latest: number | null;
    peakForecast: number | null;
    peakForecastLabel: string | null;
    points: FloodDischargePoint[];
  };
  error?: string;
}

export interface NeighborhoodSummary {
  name: string;
  displayName: string;
  centerLat: number;
  centerLng: number;
  minIgm: number;
  medianIgm: number;
  maxIgm: number;
  // Cuantiles ordenados (41 valores: 0%, 2.5%, ..., 100%) para calcular % inundado en vivo al mover el slider
  quantilesIgm: number[];
  // Contorno simplificado [lat, lng][] para resaltar en el mapa al hacer clic
  ring: Array<[number, number]>;
}

export interface NeighborhoodsResponse {
  success: boolean;
  source: 'geo.gualeguaychu.gov.ar' | 'cache';
  updatedAt: string;
  neighborhoods: NeighborhoodSummary[];
  error?: string;
}

export interface CriticalFacility {
  id: string;
  name: string;
  kind: 'salud' | 'bomberos';
  lat: number;
  lng: number;
  address: string;
  sourceLabel: string;
  elevationIgm: number | null;
}

export interface FacilitiesResponse {
  success: boolean;
  source: 'geo.gualeguaychu.gov.ar' | 'cache';
  updatedAt: string;
  facilities: CriticalFacility[];
  error?: string;
}

export interface UserAlert {
  id: string;
  deviceId: string;
  port: RiverPort;
  threshold: number;
  label: string;
  email: string;
  soundEnabled: boolean;
  createdAt: string;
  triggeredAt: string | null;
}

export interface ReferenceLandmark {
  id: string;
  name: string;
  shortLabel: string;
  lat: number;
  lng: number;
  kind: 'puerto' | 'costa' | 'barrio' | 'parque';
  criticalHeight: number;
  description: string;
}
