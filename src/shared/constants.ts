import type { FloodMilestone, ReferenceLandmark } from './types';

// Límites oficiales por puerto basados en carpetas.gs del proyecto original
export const THRESHOLDS = {
  local: {
    alerta: 3.5,
    evacuacion: 3.8,
  },
  boca: {
    alerta: 2.9,
    evacuacion: 3.15,
  },
} as const;

// Hitos oficiales extraídos de DATOS_DETALLES_BASE (carpetas.gs)
export const OFFICIAL_MILESTONES: FloodMilestone[] = [
  { altura: 2.3, evento: 'Comienzan anegamientos en sectores ribereños bajos', tipo: 'observacion', puerto: 'Puerto Local' },
  { altura: 2.5, evento: 'Afectación de sectores costeros bajos', tipo: 'observacion', puerto: 'Puerto Local' },
  { altura: 2.9, evento: 'Nivel de Alerta en Boca Gualeguaychú', tipo: 'alerta', puerto: 'Puerto Boca' },
  { altura: 3.15, evento: 'Nivel de Evacuación en Boca Gualeguaychú', tipo: 'evacuacion', puerto: 'Puerto Boca' },
  { altura: 3.5, evento: 'Nivel Oficial de Alerta en Puerto Gualeguaychú', tipo: 'alerta', puerto: 'Puerto Local' },
  { altura: 3.56, evento: 'Evacuación preventiva del Camino de la Península', tipo: 'evacuacion', puerto: 'Puerto Local' },
  { altura: 3.65, evento: 'Regreso de evacuados y cierre del Centro de Evacuación (2023)', tipo: 'observacion', year: 2023, puerto: 'Puerto Local' },
  { altura: 3.7, evento: 'Desbordes en zonas costeras y operativo de Defensa Civil', tipo: 'evacuacion', puerto: 'Puerto Local' },
  { altura: 3.8, evento: 'Nivel Oficial de Evacuación en Puerto Gualeguaychú', tipo: 'evacuacion', puerto: 'Puerto Local' },
  { altura: 3.99, evento: 'Inundación histórica (1930)', tipo: 'historica', year: 1930, puerto: 'Puerto Local' },
  { altura: 4.0, evento: 'Inundación histórica (1993)', tipo: 'historica', year: 1993, puerto: 'Puerto Local' },
  { altura: 4.02, evento: 'Inundación histórica (2002)', tipo: 'historica', year: 2002, puerto: 'Puerto Local' },
  { altura: 4.17, evento: 'Inundación histórica (1998)', tipo: 'historica', year: 1998, puerto: 'Puerto Local' },
  { altura: 4.22, evento: 'Inundaciones históricas (2010, 2015) y máxima creciente de 2023', tipo: 'historica', year: 2023, puerto: 'Puerto Local' },
  { altura: 4.28, evento: 'Inundación histórica (2009)', tipo: 'historica', year: 2009, puerto: 'Puerto Local' },
  { altura: 4.35, evento: 'Inundación histórica (1955)', tipo: 'historica', year: 1955, puerto: 'Puerto Local' },
  { altura: 4.45, evento: 'Inundación histórica (1940)', tipo: 'historica', year: 1940, puerto: 'Puerto Local' },
  { altura: 4.48, evento: 'Inundación histórica (1973)', tipo: 'historica', year: 1973, puerto: 'Puerto Local' },
  { altura: 4.61, evento: 'Inundación histórica (1983)', tipo: 'historica', year: 1983, puerto: 'Puerto Local' },
  { altura: 4.62, evento: 'Inundación histórica (2019)', tipo: 'historica', year: 2019, puerto: 'Puerto Local' },
  { altura: 4.82, evento: 'Inundación histórica (1984)', tipo: 'historica', year: 1984, puerto: 'Puerto Local' },
  { altura: 5.1, evento: 'Inundación histórica (1966)', tipo: 'historica', year: 1966, puerto: 'Puerto Local' },
  { altura: 5.22, evento: 'Inundación histórica (2007)', tipo: 'historica', year: 2007, puerto: 'Puerto Local' },
  { altura: 5.38, evento: 'Inundación histórica (1972)', tipo: 'historica', year: 1972, puerto: 'Puerto Local' },
  { altura: 6.6, evento: 'Inundación histórica (1959)', tipo: 'historica', year: 1959, puerto: 'Puerto Local' },
  { altura: 7.28, evento: 'Máxima creciente histórica registrada (1978)', tipo: 'historica', year: 1978, puerto: 'Puerto Local' },
];

// Cero oficial de la escala de Puerto Gualeguaychú referido al plano IGM/IGN (-0,498 m IGM ≈ -0,50 m).
// Por lo tanto: nivel en m IGM (s.n.m.) = lectura de Puerto Local + PUERTO_LOCAL_ZERO_IGM_M.
export const PUERTO_LOCAL_ZERO_IGM_M = -0.5;

// Escenarios rápidos de simulación para el mapa
export const SIMULATION_PRESETS = [
  { label: '2,30 m', value: 2.3, note: 'Anegamientos bajos' },
  { label: '2,90 m', value: 2.9, note: 'Alerta Boca' },
  { label: '3,50 m', value: 3.5, note: 'Alerta Local' },
  { label: '3,80 m', value: 3.8, note: 'Evacuación Local' },
  { label: '4,22 m', value: 4.22, note: 'Máx. 2023' },
  { label: '4,72 m', value: 4.72, note: 'Creciente mar. 2024' },
  { label: '5,22 m', value: 5.22, note: 'Creciente 2007' },
  { label: '7,28 m', value: 7.28, note: 'Récord 1978' },
] as const;

// Puntos de referencia de Gualeguaychú y alrededores (coordenadas reales)
export const GUALEGUAYCHU_CENTER = { lat: -33.0125, lng: -58.5045 };

export const MAP_BOUNDS = {
  south: -33.088,
  west: -58.562,
  north: -32.968,
  east: -58.442,
} as const;

export const REFERENCE_LANDMARKS: ReferenceLandmark[] = [
  {
    id: 'puerto-local',
    name: 'Puerto Gualeguaychú (Prefectura)',
    shortLabel: 'Puerto Local',
    lat: -33.01596,
    lng: -58.50583,
    kind: 'puerto',
    criticalHeight: 3.5,
    description: 'Prefectura Naval y Galpones del Puerto (cero ≈ −0,50 m IGM). Alerta en 3,50 m y evacuación en 3,80 m.',
  },
  {
    id: 'puerto-boca',
    name: 'Puerto Boca (Desembocadura)',
    shortLabel: 'Puerto Boca',
    lat: -33.07399,
    lng: -58.42026,
    kind: 'puerto',
    criticalHeight: 2.9,
    description: 'Destacamento Puerto Boca en la confluencia con el Río Uruguay. Alerta en 2,90 m y evacuación en 3,15 m.',
  },
  {
    id: 'costanera',
    name: 'Costanera Norte / Obeliscos',
    shortLabel: 'Costanera',
    lat: -33.0106,
    lng: -58.50506,
    kind: 'costa',
    criticalHeight: 2.5,
    description: 'Sector ribereño de Obeliscos y Costanera Norte con anegamientos tempranos sobre calzada y paseos.',
  },
  {
    id: 'camino-costa',
    name: 'Camino de la Costa',
    shortLabel: 'Cam. Costa',
    lat: -33.025,
    lng: -58.5052,
    kind: 'barrio',
    criticalHeight: 3.8,
    description: 'Traza ribereña sur (mojón IGM #CC3 ~3,5 m IGM). Uno de los primeros sectores viales en cortarse.',
  },
  {
    id: 'peninsula',
    name: 'Paseo / Camino de la Península',
    shortLabel: 'Península',
    lat: -33.0005,
    lng: -58.5008,
    kind: 'barrio',
    criticalHeight: 3.56,
    description: 'Acceso norte por Bv. De León sobre la ribera y humedales. Evacuación preventiva desde los 3,56 m.',
  },
  {
    id: 'parque-unzue',
    name: 'Parque Unzué',
    shortLabel: 'P. Unzué',
    lat: -33.01042,
    lng: -58.49176,
    kind: 'parque',
    criticalHeight: 3.5,
    description: 'Parque Saturnino Unzué en la margen oriental, cruzando el Puente Méndez Casariego.',
  },
  {
    id: 'gualeyan',
    name: 'Puente Arroyo Gualeyán',
    shortLabel: 'A° Gualeyán',
    lat: -32.97214,
    lng: -58.51625,
    kind: 'parque',
    criticalHeight: 3.5,
    description: 'Cruce norte del Arroyo Gualeyán (datos IGN / Municipalidad de Gualeguaychú).',
  },
  {
    id: 'pueblo-belgrano',
    name: 'Pueblo General Belgrano',
    shortLabel: 'P. Belgrano',
    lat: -33.01716,
    lng: -58.46844,
    kind: 'barrio',
    criticalHeight: 3.8,
    description: 'Localidad al este del río Gualeguaychú y del Parque Unzué.',
  },
];

// Teléfonos útiles de emergencia (conservados de footer.html)
export const EMERGENCY_NUMBERS = [
  { number: '100', label: 'Bomberos' },
  { number: '101', label: 'Policía' },
  { number: '103', label: 'Defensa Civil' },
  { number: '106', label: 'Náutica' },
  { number: '107', label: 'Emergencia Médica' },
  { number: '641628', label: 'Ambiental' },
] as const;

export const OFFICIAL_RIVER_URL = 'https://gualeguaychu.gov.ar/alturadelrio';
export const GOOGLE_SHEET_URL = 'https://docs.google.com/spreadsheets/d/1M3DBx_YGhm5VLLB_wxVr6mY_TEWgL_P0LGW5bWFAAW0';
