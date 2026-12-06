/** Capas de lectura de la red. Todo sale de datos del backend: pistas, límite y apto para bus por calle, y velocidad medida. */
export type Layer = 'congestion' | 'lanes' | 'speed' | 'busable'
export const layerOptions: [Layer, string][] = [['congestion', 'Congestión'], ['lanes', 'Pistas'], ['speed', 'Vs. límite'], ['busable', 'Apta bus']]

export const laneColors = ['#2a5b6e', '#2f8fa8', '#37c0dd', '#7ff0ff', '#ffffff']
export const speedBands = [
  { from: 0, label: 'Menos de 40 % del límite', color: '#d93a55' },
  { from: 0.4, label: '40 a 60 %', color: '#f97316' },
  { from: 0.6, label: '60 a 80 %', color: '#eab308' },
  { from: 0.8, label: '80 % o más', color: '#0f9f74' },
]
export const BUSABLE = '#4fe8f7', NOT_BUSABLE = '#3a4056'

/** Velocidad medida sobre el límite del modelo; -1 si falta alguno de los dos. */
export const speedRatio = (mean: number | undefined, limit: number) =>
  mean == null || !Number.isFinite(mean) || !(limit > 0) ? -1 : Math.round((mean / limit) * 1000) / 1000

/** Color y grosor de cada capa (expresiones de MapLibre); la congestión usa el estilo de siempre. */
export function paintFor(layer: Layer): { color: unknown; width: unknown } | null {
  if (layer === 'lanes') return {
    color: ['match', ['get', 'lanes'], 1, laneColors[0], 2, laneColors[1], 3, laneColors[2], 4, laneColors[3], laneColors[4]],
    width: ['interpolate', ['linear'], ['coalesce', ['get', 'lanes'], 1], 1, 3, 5, 12],
  }
  if (layer === 'speed') return {
    color: ['step', ['get', 'ratio'], '#4a5168', 0, ...speedBands.flatMap((b) => b.from === 0 ? [b.color] : [b.from, b.color])],
    width: 6,
  }
  if (layer === 'busable') return {
    color: ['case', ['==', ['get', 'allows_bus_lane'], true], BUSABLE, NOT_BUSABLE],
    width: ['case', ['==', ['get', 'allows_bus_lane'], true], 7, 3],
  }
  return null
}

export function legendOf(layer: Layer): { label: string; color: string }[] | null {
  if (layer === 'lanes') return laneColors.map((color, i) => ({ label: `${i + 1} ${i === 0 ? 'pista' : 'pistas'}`, color }))
  if (layer === 'speed') return speedBands.map((b) => ({ label: b.label, color: b.color }))
  if (layer === 'busable') return [{ label: 'Admite pista de bus', color: BUSABLE }, { label: 'No la admite', color: NOT_BUSABLE }]
  return null
}
