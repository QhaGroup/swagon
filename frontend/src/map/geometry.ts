/* Ajuste SOLO de dibujo para las calles de la demo: lleva al semáforo J001311 los tramos que llegan a él.
   Trazado base: OpenStreetMap (mapa vectorial). Otros ids se dibujan tal como llegan del backend. */
import type { MapResponse } from '../api'

const PROVIDENCIA: [number, number] = [-70.60598, -33.41979]
/** Cruce principal de la zona en pantalla. */
export let LIGHT = PROVIDENCIA
export const isProvidencia = () => LIGHT === PROVIDENCIA
export function setAnchor(map: MapResponse) {
  const lights = map.features.filter((f) => f.properties.kind === 'traffic_light').map((f) => f.geometry.coordinates as [number, number])
  const near = Math.hypot(map.zone.center[0] - PROVIDENCIA[0], map.zone.center[1] - PROVIDENCIA[1]) < 0.002
  LIGHT = near ? PROVIDENCIA : lights[0] ?? map.zone.center as [number, number]
}

const fix: Record<string, (line: number[][]) => number[][]> = {
  prov_w: (l) => [...l.slice(0, -1), LIGHT],
  leones_s: (l) => [...l.slice(0, -1).filter((p) => p[1] < LIGHT[1]), LIGHT],
}

export const lineOf = (f: MapResponse['features'][number]) => {
  const line = f.geometry.coordinates as number[][]
  return fix[f.properties.id]?.(line) ?? line
}
