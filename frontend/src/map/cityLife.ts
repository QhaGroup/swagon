/* Ambiente de la bienvenida: la cámara gira y pasan luces por las calles del mapa.
   Es decorativo: no representa tráfico medido ni simulado. */
import type { GeoJSONSource, Map as MlMap } from 'maplibre-gl'

type Road = { line: number[][]; at: number[]; length: number; offset: number; speed: number; color: number }

const metres = (a: number[], b: number[]) => Math.hypot((a[0] - b[0]) * 92900, (a[1] - b[1]) * 111000)

function roadsOf(m: MlMap): Road[] {
  const found = m.querySourceFeatures('openmaptiles', { sourceLayer: 'transportation', filter: ['match', ['get', 'class'], ['trunk', 'primary', 'secondary', 'tertiary', 'minor'], true, false] })
  const lines = found.flatMap((f) => f.geometry.type === 'LineString' ? [f.geometry.coordinates] : f.geometry.type === 'MultiLineString' ? f.geometry.coordinates : [])
  return lines.map((line, i) => {
    const at = [0]
    for (let k = 1; k < line.length; k++) at.push(at[k - 1] + metres(line[k - 1], line[k]))
    return { line, at, length: at[at.length - 1], offset: (i * 97) % 400, speed: 8 + (i * 13) % 12, color: i % 2 }
  }).filter((r) => r.length > 90).sort((a, b) => b.length - a.length).slice(0, 60)
}

function pointAt(r: Road, d: number) {
  const k = Math.max(1, r.at.findIndex((x) => x >= d))
  const t = (d - r.at[k - 1]) / (r.at[k] - r.at[k - 1] || 1)
  return [0, 1].map((i) => r.line[k - 1][i] + (r.line[k][i] - r.line[k - 1][i]) * t)
}

/** Inicia el ambiente y devuelve la función que lo detiene. */
export function cityLife(m: MlMap) {
  const still = matchMedia('(prefers-reduced-motion: reduce)').matches
  const empty = { type: 'FeatureCollection' as const, features: [] }
  m.addSource('life', { type: 'geojson', data: empty })
  const color = ['match', ['get', 'color'], 0, '#4fe8f7', '#c4a8ff'] as never
  m.addLayer({ id: 'life-glow', type: 'line', source: 'life', layout: { 'line-cap': 'round' }, paint: { 'line-color': color, 'line-width': 12, 'line-blur': 9, 'line-opacity': 0.6 } })
  m.addLayer({ id: 'life', type: 'line', source: 'life', layout: { 'line-cap': 'round' }, paint: { 'line-color': color, 'line-width': 3.5 } })

  let roads: Road[] = []
  let frame = 0
  let last = 0
  let drawn = 0
  // Menos resolución en la bienvenida: el fondo queda suave y la animación corre fluida.
  const ratio = m.getPixelRatio()
  m.setPixelRatio(0.75)
  const start = performance.now()
  const tick = (now: number) => {
    // 30 cuadros por segundo bastan para las luces y cuestan la mitad.
    if (now - drawn < 33) { frame = requestAnimationFrame(tick); return }
    drawn = now
    // Las teselas llegan de a poco: se releen las calles durante los primeros segundos.
    if (now - last > 1000 && (now - start < 6000 || !roads.length)) { roads = roadsOf(m); last = now }
    const seconds = (now - start) / 1000
    ;(m.getSource('life') as GeoJSONSource).setData({
      type: 'FeatureCollection',
      features: roads.map((r) => {
        const head = (r.offset + seconds * r.speed) % (r.length + 60)
        const from = Math.max(0, head - 45), to = Math.min(r.length, head)
        const line = to > from ? [pointAt(r, from), ...r.line.filter((_, i) => r.at[i] > from && r.at[i] < to), pointAt(r, to)] : []
        return { type: 'Feature' as const, properties: { color: r.color }, geometry: { type: 'LineString' as const, coordinates: line } }
      }).filter((f) => f.geometry.coordinates.length > 1),
    })
    if (!still) {
      m.setBearing(-20 + seconds * 0.45)
      frame = requestAnimationFrame(tick)
    }
  }
  frame = requestAnimationFrame(tick)

  return () => {
    cancelAnimationFrame(frame)
    if (!m.style) return
    m.setPixelRatio(ratio)
    for (const id of ['life', 'life-glow']) if (m.getLayer(id)) m.removeLayer(id)
    if (m.getSource('life')) m.removeSource('life')
  }
}
