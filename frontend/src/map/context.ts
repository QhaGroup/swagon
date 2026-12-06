/* Capas de entorno con datos reales de OpenStreetMap (vía OpenMapTiles). Pueden estar incompletas: la interfaz lo dice. */
import type { Map as MlMap } from 'maplibre-gl'
import { serviceOf, type Service } from './social'

export type ContextId = 'sensitive' | 'metro' | 'active' | 'stops' | 'parking'
export const groups: { id: ContextId; label: string; short: string; color: string; title: string; hint: string }[] = [
  { id: 'sensitive', label: 'Servicios públicos: salud, educación, seguridad y municipales', short: 'Servicios públicos', color: '#ff8fb1', title: 'Servicios públicos', hint: 'Salud, educación, seguridad y municipales' },
  { id: 'metro', label: 'Metro: estaciones y accesos', short: 'Metro', color: '#b18cff', title: 'Metro', hint: 'Estaciones y accesos' },
  { id: 'active', label: 'Ciclovías segregadas y calles peatonales', short: 'Ciclovías y peatonales', color: '#3ee6a0', title: 'Ciclovías y peatonales', hint: 'Ciclovías segregadas y calles peatonales' },
  { id: 'stops', label: 'Paraderos de bus (OpenStreetMap)', short: 'Paraderos', color: '#ffd08a', title: 'Paraderos de bus', hint: 'Paradas registradas en OpenStreetMap' },
  { id: 'parking', label: 'Estacionamientos y bicicletas', short: 'Estacionamiento y bicis', color: '#8ab4ff', title: 'Estacionamientos y bicicletas', hint: 'Estacionamientos y puntos de bicicleta' },
]

const SRC = 'openmaptiles'
const isClass = (...c: string[]) => ['match', ['get', 'class'], c, true, false]
const SENSITIVE = ['hospital', 'school', 'college', 'police', 'fire_station', 'town_hall']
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

/** Servicios públicos de las teselas ya cargadas (OpenStreetMap). Sin repetidos: una misma tesela borde duplica el punto. */
export function queryServices(m: MlMap): Service[] {
  if (!m.getSource(SRC)) return []
  const out = new Map<string, Service>()
  for (const f of m.querySourceFeatures(SRC, { sourceLayer: 'poi', filter: filters.sensitive as never })) {
    if (f.geometry.type !== 'Point') continue
    const info = serviceOf(f.properties.subclass as string | undefined)
    if (!info) continue
    const coordinates = (f.geometry as unknown as { coordinates: number[] }).coordinates
    const name = (f.properties.name as string | undefined) ?? info.kind
    out.set(`${name}@${coordinates.map((c) => c.toFixed(4))}`, { name, kind: info.kind, group: info.group, coordinates })
  }
  return [...out.values()]
}
