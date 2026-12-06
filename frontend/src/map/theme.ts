/* Estilo urbano nocturno sobre el mapa base (esquema OpenMapTiles): calles, agua, áreas verdes, árboles y edificios. */
import type { GeoJSONSource, Map as MlMap } from 'maplibre-gl'
import { LIGHT } from './geometry'

export const FOCUS = '#4fe8f7'
const ground = '#1b2132', water = '#12304a', green = '#124244', road = '#3a4560', roadMain = '#4a5878', kerb = '#0d1019'
const greens = [
  ['park', ['all']],
  ['landcover', ['match', ['get', 'class'], ['grass', 'wood'], true, false]],
  ['landuse', ['match', ['get', 'class'], ['park', 'cemetery', 'pitch', 'garden', 'playground'], true, false]],
] as const
const main = ['match', ['get', 'class'], ['motorway', 'trunk', 'primary', 'secondary'], true, false]
const drivable = ['match', ['get', 'class'], ['motorway', 'trunk', 'primary', 'secondary', 'tertiary', 'minor', 'service'], true, false]
const width = (extra: number) => ['interpolate', ['exponential', 1.6], ['zoom'],
  13, ['+', ['match', ['get', 'class'], ['motorway', 'trunk', 'primary'], 3, ['secondary', 'tertiary'], 2, 1], extra / 4],
  18, ['+', ['match', ['get', 'class'], ['motorway', 'trunk', 'primary'], 34, ['secondary', 'tertiary'], 24, 'minor', 15, 7], extra]]

export function applyTheme(m: MlMap) {
  for (const layer of m.getStyle().layers) {
    const source = 'source-layer' in layer ? layer['source-layer'] : undefined
    if (source === 'poi' || source === 'aerodrome_label' || source === 'building' || (source === 'transportation' && layer.type !== 'symbol')) { m.removeLayer(layer.id); continue }
    if (layer.type === 'background') m.setPaintProperty(layer.id, 'background-color', ground)
    else if (layer.type === 'fill') m.setPaintProperty(layer.id, 'fill-color', source === 'water' ? water : ground)
    else if (layer.type === 'line') m.setPaintProperty(layer.id, 'line-color', source === 'waterway' ? water : '#2c3550')
    else if (layer.type === 'symbol') {
      m.setPaintProperty(layer.id, 'text-color', '#c3cbdd')
      m.setPaintProperty(layer.id, 'text-halo-color', kerb)
    }
  }
  if (!m.getSource('openmaptiles')) return
  const labels = m.getStyle().layers.find((l) => l.type === 'symbol')?.id
  const base = { source: 'openmaptiles', layout: { 'line-cap': 'round', 'line-join': 'round' } } as const
  for (const [i, [name, filter]] of greens.entries()) m.addLayer({ id: `green-${i}`, type: 'fill', source: 'openmaptiles', 'source-layer': name, filter: filter as never, paint: { 'fill-color': green } }, labels)
  m.addLayer({ ...base, id: 'paths', type: 'line', 'source-layer': 'transportation', filter: ['match', ['get', 'class'], ['path', 'pedestrian', 'track'], true, false] as never, paint: { 'line-color': '#4a6299', 'line-width': 2 } }, labels)
  m.addLayer({ ...base, id: 'road-kerb', type: 'line', 'source-layer': 'transportation', filter: drivable as never, paint: { 'line-color': kerb, 'line-width': width(5) as never } }, labels)
  m.addLayer({ ...base, id: 'road', type: 'line', 'source-layer': 'transportation', filter: drivable as never, paint: { 'line-color': ['case', main, roadMain, road] as never, 'line-width': width(0) as never } }, labels)
  m.addLayer({ id: 'road-lanes', type: 'line', source: 'openmaptiles', 'source-layer': 'transportation', minzoom: 15.5, filter: main as never, paint: { 'line-color': '#dbe6ff', 'line-width': 1.2, 'line-opacity': 0.75, 'line-dasharray': [5, 6] } }, labels)
  m.addLayer({
    id: 'buildings-3d', type: 'fill-extrusion', source: 'openmaptiles', 'source-layer': 'building', minzoom: 13,
    paint: {
      'fill-extrusion-color': ['interpolate', ['linear'], ['coalesce', ['get', 'render_height'], 12], 0, '#2d3550', 40, '#38415f', 120, '#475070'],
      // Opaco: la transparencia obliga a mezclar cada píxel y cuesta ~10 fps en una GPU integrada. minzoom 13: las teselas lejanas (con el mapa inclinado) también traen edificios.
      'fill-extrusion-opacity': 1, 'fill-extrusion-vertical-gradient': true,
      'fill-extrusion-height': ['coalesce', ['get', 'render_height'], 12], 'fill-extrusion-base': ['coalesce', ['get', 'render_min_height'], 0],
    },
  })
  m.addLayer({
    id: 'park-names', type: 'symbol', source: 'openmaptiles', 'source-layer': 'poi', minzoom: 14.5, filter: ['match', ['get', 'class'], ['park', 'garden'], true, false] as never,
    layout: { 'text-field': ['get', 'name'], 'text-size': 13, 'text-font': ['Noto Sans Bold'], 'text-max-width': 9 },
    paint: { 'text-color': '#b9f3d8', 'text-halo-color': '#0a2a28', 'text-halo-width': 1.6 },
  })
  plantTrees(m)
}

/** Árboles solo en áreas verdes cercanas al cruce. La rejilla fija evita duplicarlos entre teselas. */
function plantTrees(m: MlMap) {
  const trees = new Map<string, [number, number]>()
  const dx = 0.000125, dy = 0.000105 // ≈ 12 m
  const inside = (x: number, y: number, rings: number[][][]) => rings.reduce((odd, ring) => {
    for (let i = 0, j = ring.length - 1; i < ring.length; j = i++) {
      const [ax, ay] = ring[i], [bx, by] = ring[j]
      if (ay > y !== by > y && x < ((bx - ax) * (y - ay)) / (by - ay) + ax) odd = !odd
    }
    return odd
  }, false)
  const circle = (cx: number, cy: number, metres: number) => [Array.from({ length: 9 }, (_, i) => {
    const a = (i % 8) * (Math.PI / 4)
    return [cx + (Math.cos(a) * metres) / 92900, cy + (Math.sin(a) * metres) / 111000]
  })]
  m.addSource('trees', { type: 'geojson', data: { type: 'FeatureCollection', features: [] } })
  for (const [id, color] of [['tree-low', '#14706a'], ['tree-top', '#1b8a7e']] as const) m.addLayer({
    id, type: 'fill-extrusion', source: 'trees', minzoom: 15, filter: ['==', ['get', 'part'], id],
    paint: { 'fill-extrusion-color': color, 'fill-extrusion-height': ['get', 'top'], 'fill-extrusion-base': ['get', 'bottom'] },
  }, 'park-names')

  const grow = () => {
    const before = trees.size
    for (const [layer, filter] of greens) for (const f of m.querySourceFeatures('openmaptiles', { sourceLayer: layer, filter: filter as never })) {
      const polygons = f.geometry.type === 'Polygon' ? [f.geometry.coordinates] : f.geometry.type === 'MultiPolygon' ? f.geometry.coordinates : []
      for (const rings of polygons) {
        const xs = rings[0].map((p: number[]) => p[0]), ys = rings[0].map((p: number[]) => p[1])
        for (let i = Math.ceil(Math.min(...xs) / dx); i * dx <= Math.max(...xs) && trees.size < 700; i++) {
          for (let j = Math.ceil(Math.min(...ys) / dy); j * dy <= Math.max(...ys) && trees.size < 700; j++) {
            const seed = Math.abs((i * 73856093) ^ (j * 19349663))
            const x = i * dx + ((seed % 7) - 3) * 0.000012, y = j * dy + ((seed % 5) - 2) * 0.000012
            const near = Math.hypot((x - LIGHT[0]) * 92900, (y - LIGHT[1]) * 111000) < 480
            if (near && seed % 4 && !trees.has(`${i},${j}`) && inside(x, y, rings)) trees.set(`${i},${j}`, [x, y])
          }
        }
      }
    }
    if (trees.size === before) return
    (m.getSource('trees') as GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: [...trees.values()].flatMap(([x, y], n) => {
        const r = 3 + (n % 3) * 0.7
        return [['tree-low', r, 2, 7], ['tree-top', r * 0.62, 7, 9.5 + (n % 3)]].map(([part, size, bottom, top]) => ({
          type: 'Feature' as const, properties: { part, bottom, top }, geometry: { type: 'Polygon' as const, coordinates: circle(x, y, size as number) },
        }))
      }),
    })
  }
  // Las teselas llegan de a poco y la bienvenida no deja el mapa en reposo.
  const timers = [1500, 4000, 8000].map((ms) => setTimeout(grow, ms))
  m.on('idle', grow)
  m.once('remove', () => timers.forEach(clearTimeout))
}
