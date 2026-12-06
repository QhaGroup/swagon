/* Capas de entorno con datos reales de OpenStreetMap (vía OpenMapTiles). Pueden estar incompletas: la interfaz lo dice. */
import type { Map as MlMap } from 'maplibre-gl'

export type ContextId = 'sensitive' | 'metro' | 'active' | 'stops' | 'parking'
export const groups: { id: ContextId; label: string; short: string; color: string }[] = [
  { id: 'sensitive', label: 'Colegios, jardines, hospitales y universidades', short: 'Colegios y hospitales', color: '#ff8fb1' },
  { id: 'metro', label: 'Metro: estaciones y accesos', short: 'Metro', color: '#b18cff' },
  { id: 'active', label: 'Ciclovías segregadas y calles peatonales', short: 'Ciclovías y peatonales', color: '#3ee6a0' },
  { id: 'stops', label: 'Paraderos de bus (OpenStreetMap)', short: 'Paraderos', color: '#ffd08a' },
  { id: 'parking', label: 'Estacionamientos y bicicletas', short: 'Estacionamiento y bicis', color: '#8ab4ff' },
]

const SRC = 'openmaptiles'
const isClass = (...c: string[]) => ['match', ['get', 'class'], c, true, false]
const SENSITIVE = ['hospital', 'school', 'college']
const filters: Record<string, unknown> = {
  sensitive: isClass(...SENSITIVE),
  metroPoi: ['any', ['all', ['==', ['get', 'class'], 'railway'], ['==', ['get', 'subclass'], 'subway']], ['==', ['get', 'subclass'], 'subway_entrance']],
  stops: isClass('bus'),
  parking: isClass('parking', 'bicycle_rental', 'bicycle_parking'),
  subway: ['all', ['==', ['get', 'class'], 'transit'], ['==', ['get', 'subclass'], 'subway']],
  cycleway: ['all', ['==', ['get', 'class'], 'path'], ['==', ['get', 'subclass'], 'cycleway']],
  pedestrian: ['all', ['==', ['get', 'class'], 'path'], ['==', ['get', 'subclass'], 'pedestrian']],
  steps: ['all', ['==', ['get', 'class'], 'path'], ['==', ['get', 'subclass'], 'steps']],
}
const color = (id: ContextId) => groups.find((g) => g.id === id)!.color
const dot = (id: ContextId, filter: unknown, id2: string, big = false) => ({
  id: id2, group: id, spec: {
    type: 'circle', source: SRC, 'source-layer': 'poi', filter, minzoom: 14,
    paint: { 'circle-color': color(id), 'circle-radius': ['interpolate', ['linear'], ['zoom'], 14, big ? 3.5 : 2.5, 18, big ? 8 : 5], 'circle-stroke-color': '#0a0b0f', 'circle-stroke-width': 1, 'circle-opacity': 0.95 },
  },
})
const name = (id: ContextId, filter: unknown, id2: string) => ({
  id: id2, group: id, spec: {
    type: 'symbol', source: SRC, 'source-layer': 'poi', filter: ['all', filter, ['has', 'name']], minzoom: 15.5,
    layout: { 'text-field': ['get', 'name'], 'text-size': 12, 'text-font': ['Noto Sans Bold'], 'text-offset': [0, 1.1], 'text-anchor': 'top', 'text-max-width': 9 },
    paint: { 'text-color': '#ffffff', 'text-halo-color': '#0a0b0f', 'text-halo-width': 1.6 },
  },
})
const line = (id: ContextId, filter: unknown, id2: string, width: number, dash?: number[]) => ({
  id: id2, group: id, spec: {
    type: 'line', source: SRC, 'source-layer': 'transportation', filter, minzoom: 14,
    layout: { 'line-cap': 'round', 'line-join': 'round' },
    paint: { 'line-color': color(id), 'line-width': width, 'line-opacity': 0.9, ...(dash ? { 'line-dasharray': dash } : {}) },
  },
})
const specs = [
  dot('sensitive', filters.sensitive, 'ctx-sensitive', true), name('sensitive', filters.sensitive, 'ctx-sensitive-name'),
  dot('metro', filters.metroPoi, 'ctx-metro', true), name('metro', filters.metroPoi, 'ctx-metro-name'), line('metro', filters.subway, 'ctx-subway', 2, [2, 2]),
  line('active', filters.cycleway, 'ctx-cycleway', 3.5), line('active', filters.pedestrian, 'ctx-pedestrian', 2.5, [1, 1.5]), line('active', filters.steps, 'ctx-steps', 2, [0.6, 1.2]),
  dot('stops', filters.stops, 'ctx-stops'),
  dot('parking', filters.parking, 'ctx-parking'),
]

export function addContext(m: MlMap) {
  if (!m.getSource(SRC)) return
  for (const { id, spec } of specs) if (!m.getLayer(id)) m.addLayer({ id, ...spec, layout: { ...(spec as { layout?: object }).layout, visibility: 'none' } } as never)
}
export function setContext(m: MlMap, active: string[]) {
  for (const { id, group } of specs) if (m.getLayer(id)) m.setLayoutProperty(id, 'visibility', active.includes(group) ? 'visible' : 'none')
}

/* Puntos sensibles cerca de lo que se cambia. Es geometría pura: distancia del punto al trazado. */
export type Nearby = { name: string; kind: string; metres: number }
const KIND: Record<string, string> = { hospital: 'Hospital', clinic: 'Clínica', school: 'Colegio', kindergarten: 'Jardín infantil', college: 'Instituto', university: 'Universidad' }

/** Distancia en metros de un punto a un trazado (lon/lat), con aproximación plana válida para unas pocas cuadras. */
export function distanceToLine(p: number[], line: number[][]): number {
  const k = [92900, 111000]
  const at = (a: number[]) => [(a[0] - p[0]) * k[0], (a[1] - p[1]) * k[1]]
  if (line.length === 1) return Math.hypot(...at(line[0]))
  let best = Infinity
  for (let i = 1; i < line.length; i++) {
    const [ax, ay] = at(line[i - 1]), [bx, by] = at(line[i])
    const dx = bx - ax, dy = by - ay, len2 = dx * dx + dy * dy
    const t = len2 === 0 ? 0 : Math.max(0, Math.min(1, -(ax * dx + ay * dy) / len2))
    best = Math.min(best, Math.hypot(ax + t * dx, ay + t * dy))
  }
  return best
}

export function nearbyFrom(points: { name?: string; subclass?: string; coordinates: number[] }[], lines: number[][][], within = 150): Nearby[] {
  const found = new Map<string, Nearby>()
  for (const pt of points) {
    const metres = Math.min(...lines.map((l) => distanceToLine(pt.coordinates, l)))
    if (!(metres <= within)) continue
    const kind = KIND[pt.subclass ?? ''] ?? 'Punto sensible'
    const key = pt.name ?? `${kind}@${pt.coordinates.map((c) => c.toFixed(4))}`
    const prev = found.get(key)
    if (!prev || metres < prev.metres) found.set(key, { name: pt.name ?? kind, kind, metres: Math.round(metres) })
  }
  return [...found.values()].sort((a, b) => a.metres - b.metres).slice(0, 3)
}

export function nearSensitive(m: MlMap, lines: number[][][], within = 150): Nearby[] {
  if (!m.getSource(SRC) || !lines.length) return []
  const feats = m.querySourceFeatures(SRC, { sourceLayer: 'poi', filter: filters.sensitive as never })
  const points = feats.filter((f) => f.geometry.type === 'Point').map((f) => ({ name: f.properties.name as string | undefined, subclass: f.properties.subclass as string | undefined, coordinates: (f.geometry as unknown as { coordinates: number[] }).coordinates }))
  return nearbyFrom(points, lines, within)
}
