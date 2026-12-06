/* "Social afectado": qué servicios públicos quedan junto a calles que la medida empeora.
   Geometría y datos reales (servicios de OpenStreetMap + impactos del backend). No inventa tiempos de respuesta. */
import type { EdgeImpact } from '../api'

export type Group = 'salud' | 'educacion' | 'seguridad' | 'municipal'
export const GROUPS: { id: Group; label: string }[] = [
  { id: 'salud', label: 'Salud' }, { id: 'educacion', label: 'Educación' }, { id: 'seguridad', label: 'Seguridad y emergencia' }, { id: 'municipal', label: 'Municipal' },
]
export type Service = { name: string; kind: string; group: Group; coordinates: number[] }

const BY_SUBCLASS: Record<string, { kind: string; group: Group }> = {
  hospital: { kind: 'Hospital', group: 'salud' }, clinic: { kind: 'Clínica', group: 'salud' },
  school: { kind: 'Colegio', group: 'educacion' }, kindergarten: { kind: 'Jardín infantil', group: 'educacion' }, college: { kind: 'Instituto', group: 'educacion' }, university: { kind: 'Universidad', group: 'educacion' },
  police: { kind: 'Comisaría', group: 'seguridad' }, fire_station: { kind: 'Bomberos', group: 'seguridad' },
  townhall: { kind: 'Municipalidad', group: 'municipal' }, courthouse: { kind: 'Tribunal', group: 'municipal' }, community_centre: { kind: 'Centro comunitario', group: 'municipal' },
}
export const serviceOf = (subclass?: string) => BY_SUBCLASS[subclass ?? '']

/** Alcance para decir que una calle "da servicio" a un lugar: acceso directo, unas pocas decenas de metros. */
export const REACH_M = 100

export type Street = { id: string; name: string; metres: number; deltaPts: number; from: number; to: number }
export type Affected = { service: Service; worse: Street[]; better: Street[] }

const k = [92900, 111000] // metros por grado en la latitud de Santiago
/** Distancia en metros de un punto a un trazado (lon/lat), con aproximación plana válida para unas pocas cuadras. */
export function distanceToLine(p: number[], line: number[][]): number {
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

/**
 * Cruza servicios con las calles cuyo estado cambia. `lines` = trazado de cada calle por id.
 * Devuelve solo los servicios con alguna calle cercana que empeora o mejora, los más afectados primero.
 */
export function socialImpact(services: Service[], impacts: EdgeImpact[], lines: Map<string, number[][]>, reach = REACH_M): { worse: Affected[]; better: Affected[] } {
  const rows: Affected[] = []
  for (const service of services) {
    const worse: Street[] = [], better: Street[] = []
    for (const e of impacts) {
      const line = lines.get(e.edge_id)
      if (!line) continue
      const metres = distanceToLine(service.coordinates, line)
      if (!(metres <= reach)) continue
      const s: Street = { id: e.edge_id, name: e.name ?? 'Calle sin nombre', metres: Math.round(metres), deltaPts: Math.round(e.delta_congestion * 100), from: e.baseline_speed_kmh, to: e.proposed_speed_kmh }
      ;(e.effect === 'worsened' ? worse : better).push(s)
    }
    worse.sort((a, b) => b.deltaPts - a.deltaPts); better.sort((a, b) => a.deltaPts - b.deltaPts)
    if (worse.length || better.length) rows.push({ service, worse, better })
  }
  const size = (a: Affected) => a.worse[0]?.deltaPts ?? 0
  return {
    worse: rows.filter((r) => r.worse.length).sort((a, b) => size(b) - size(a)),
    better: rows.filter((r) => !r.worse.length).sort((a, b) => a.better[0].deltaPts - b.better[0].deltaPts),
  }
}

export type Nearby = { name: string; kind: string; metres: number }
/** Servicios a menos de `within` metros de lo que se cambia, los más cercanos primero (sin repetir el mismo lugar). */
export function nearChange(services: Service[], lines: number[][][], within = 150): Nearby[] {
  const found = new Map<string, Nearby>()
  for (const s of services) {
    const metres = Math.min(...lines.map((l) => distanceToLine(s.coordinates, l)))
    if (!(metres <= within)) continue
    const key = `${s.name}@${s.coordinates.map((c) => c.toFixed(4))}`
    const prev = found.get(key)
    if (!prev || metres < prev.metres) found.set(key, { name: s.name, kind: s.kind, metres: Math.round(metres) })
  }
  return [...found.values()].sort((a, b) => a.metres - b.metres).slice(0, 3)
}
