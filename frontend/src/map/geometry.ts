/* Ajuste SOLO de dibujo para las calles de la demo: lleva al semáforo J001311 los tramos que llegan a él.
   Trazado base: OpenStreetMap (mapa vectorial). Otros ids se dibujan tal como llegan del backend. */
import type { MapResponse } from '../api'

export const LIGHT: [number, number] = [-70.60598, -33.41979]

const fix: Record<string, (line: number[][]) => number[][]> = {
  prov_w: (l) => [...l.slice(0, -1), LIGHT],
  leones_s: (l) => [...l.slice(0, -1).filter((p) => p[1] < LIGHT[1]), LIGHT],
}

export const lineOf = (f: MapResponse['features'][number]) => {
  const line = f.geometry.coordinates as number[][]
  return fix[f.properties.id]?.(line) ?? line
}
