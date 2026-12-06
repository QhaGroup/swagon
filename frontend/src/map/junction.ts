/* Cruce Providencia / Los Leones: pasos peatonales y semáforos. Es dibujo de contexto:
   la posición de cada cabezal es aproximada y sus luces no representan fases reales. */
import { Marker, type Map as MlMap } from 'maplibre-gl'
import { LIGHT } from './geometry'

const KX = 92900, KY = 111000
/** Punto a `ahead` m del cruce en la dirección dada y `side` m hacia un costado. */
const at = ([dx, dy]: number[], ahead: number, side: number): [number, number] =>
  [LIGHT[0] + (dx * ahead - dy * side) / KX, LIGHT[1] + (dy * ahead + dx * side) / KY]
const unit = (to: number[]) => {
  const x = (to[0] - LIGHT[0]) * KX, y = (to[1] - LIGHT[1]) * KY
  return [x / Math.hypot(x, y), y / Math.hypot(x, y)]
}
// Cuatro accesos: Providencia poniente y oriente, Los Leones sur y norte.
const arms = [[-70.60663, -33.42012], [-70.60425, -33.41931], [-70.60562, -33.42067], [-70.60625, -33.41925]].map(unit)

export function addJunction(m: MlMap, onClick: () => void) {
  const stripes = arms.flatMap((d) => [-6, -3.6, -1.2, 1.2, 3.6, 6].map((s) => ({
    type: 'Feature' as const, properties: {},
    geometry: { type: 'Polygon' as const, coordinates: [[at(d, 14, s - 0.65), at(d, 19, s - 0.65), at(d, 19, s + 0.65), at(d, 14, s + 0.65), at(d, 14, s - 0.65)]] },
  })))
  m.addSource('crosswalks', { type: 'geojson', data: { type: 'FeatureCollection', features: stripes } })
  m.addLayer({ id: 'crosswalks', type: 'fill', source: 'crosswalks', minzoom: 16, paint: { 'fill-color': '#eef4ff', 'fill-opacity': 0.92 } })

  return arms.map((d, i) => {
    const head = document.createElement('button')
    head.className = 'signal'
    head.innerHTML = i % 2 ? '<i></i><i></i><i class="on"></i>' : '<i class="on"></i><i></i><i></i>'
    head.setAttribute('aria-label', 'Semáforo Providencia / Los Leones')
    head.onclick = (e) => { e.stopPropagation(); onClick() }
    new Marker({ element: head, anchor: 'bottom' }).setLngLat(at(d, 19, 9)).addTo(m)
    return head
  })
}
