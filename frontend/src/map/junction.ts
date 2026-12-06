/* Semáforos del mapa. En el cruce principal, además, pasos peatonales. Es dibujo de contexto:
   la posición de los cabezales es aproximada y sus luces no representan fases reales. */
import { Marker, type Map as MlMap } from 'maplibre-gl'
import type { MapResponse } from '../api'
import { isProvidencia, LIGHT } from './geometry'

const KX = 92900, KY = 111000
/** Punto a `ahead` m del cruce en la dirección dada y `side` m hacia un costado. */
const at = ([dx, dy]: number[], ahead: number, side: number): [number, number] =>
  [LIGHT[0] + (dx * ahead - dy * side) / KX, LIGHT[1] + (dy * ahead + dx * side) / KY]
const unit = (to: number[]) => {
  const x = (to[0] - LIGHT[0]) * KX, y = (to[1] - LIGHT[1]) * KY
  return [x / Math.hypot(x, y), y / Math.hypot(x, y)]
}
// Cuatro accesos de Providencia con Los Leones: poniente, oriente, sur y norte.
const providencia = [[-70.60663, -33.42012], [-70.60425, -33.41931], [-70.60562, -33.42067], [-70.60625, -33.41925]]
/** Accesos del cruce principal; fuera de Providencia salen de las calles que llegan a él. */
const armsOf = (data: MapResponse) => (isProvidencia() ? providencia : data.features.filter((f) => f.properties.kind === 'edge').flatMap((f) => {
  const line = f.geometry.coordinates as number[][]
  const [first, last] = [line[0], line[line.length - 1]]
  return metres(first) < 5 ? [line[1]] : metres(last) < 5 ? [line[line.length - 2]] : []
})).map(unit)
const metres = (c: number[]) => Math.hypot((c[0] - LIGHT[0]) * KX, (c[1] - LIGHT[1]) * KY)

export type Signal = { id: string; el: HTMLElement }

export function addSignals(m: MlMap, data: MapResponse, onClick: (id: string) => void): Signal[] {
  const lights = data.features.filter((f) => f.properties.kind === 'traffic_light')
    .map((f) => ({ id: f.properties.id, name: f.properties.name ?? f.properties.id, cycle: f.properties.cycle_seconds as number | undefined, at: f.geometry.coordinates as [number, number] }))
    .map((l) => ({ ...l, d: metres(l.at) })).filter((l) => l.d < 360).sort((a, b) => a.d - b.d)

  const head = (id: string, name: string, position: [number, number], green: boolean, small: boolean, cycle?: number): Signal => {
    const el = document.createElement('button')
    el.className = small ? 'signal small' : 'signal'
    el.innerHTML = green ? '<i></i><i></i><i class="on"></i>' : '<i class="on"></i><i></i><i></i>'
    el.setAttribute('aria-label', `Semáforo ${name}`)
    el.title = `Semáforo ${name}${cycle ? ` · ciclo de ${cycle} s (modelo)` : ''}`
    el.onclick = (e) => { e.stopPropagation(); onClick(id) }
    new Marker({ element: el, anchor: 'bottom' }).setLngLat(position).addTo(m)
    return { id, el }
  }

  const main = lights[0] && lights[0].d < 60 ? lights[0] : null
  const others = lights.filter((l) => l !== main).map((l, i) => head(l.id, l.name, l.at, i % 2 === 0, true, l.cycle))
  if (!main) return others

  const arms = armsOf(data)
  const stripes = arms.flatMap((d) => [-6, -3.6, -1.2, 1.2, 3.6, 6].map((s) => ({
    type: 'Feature' as const, properties: {},
    geometry: { type: 'Polygon' as const, coordinates: [[at(d, 14, s - 0.65), at(d, 19, s - 0.65), at(d, 19, s + 0.65), at(d, 14, s + 0.65), at(d, 14, s - 0.65)]] },
  })))
  m.addSource('crosswalks', { type: 'geojson', data: { type: 'FeatureCollection', features: stripes } })
  m.addLayer({ id: 'crosswalks', type: 'fill', source: 'crosswalks', minzoom: 16, paint: { 'fill-color': '#eef4ff', 'fill-opacity': 0.92 } })

  return [...arms.map((d, i) => head(main.id, main.name, at(d, 19, 9), i % 2 === 1, false, main.cycle)), ...others]
}
