/* Intérprete SIMULADO por reglas: convierte una pregunta en medidas del contrato. Reemplazar por la IA cuando exista. */
import { api, type Intervention, type MapResponse } from './api'
import { LIGHT } from './map/geometry'

export type Measure = { label: string; value: Intervention }

const toLight = (f: MapResponse['features'][number]) => {
  const points = (f.properties.kind === 'edge' ? f.geometry.coordinates : [f.geometry.coordinates]) as number[][]
  return Math.min(...points.map((p) => Math.hypot(p[0] - LIGHT[0], p[1] - LIGHT[1])))
}
const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')
/** "Av. Providencia (poniente)" -> "Providencia" */
export const shortName = (name: string) => name.replace(/^(Av\.|Avenida)\s+/i, '').replace(/\s*\(.*\)$/, '')
const streetsOf = (map: MapResponse) => map.features.filter((f) => f.properties.kind === 'edge' && f.properties.name)
/** Calle nombrada en la pregunta; gana el nombre más largo (Nueva Providencia antes que Providencia). */
const mentioned = (q: string, map: MapResponse) => [...new Set(streetsOf(map).map((f) => norm(shortName(f.properties.name!))))].filter((n) => q.includes(n)).sort((a, b) => b.length - a.length)[0]

/** Preguntas de ejemplo con las calles de la zona. */
export function examplesFor(map: MapResponse) {
  // Las calles que llegan al cruce (unos 50 m) conservan el orden de la zona: la principal va primero.
  const rank = (f: MapResponse['features'][number]) => Math.max(0.0005, toLight(f))
  const names = [...new Set(streetsOf(map).sort((a, b) => rank(a) - rank(b)).map((f) => shortName(f.properties.name!)))]
  const main = names[0]
  const other = names.find((n) => !n.includes(main)) ?? main
  return main ? [
    { chip: `Bus en ${main}`, text: `¿Qué pasa si dejo una pista solo bus en ${main}?` },
    { chip: `30 km/h en ${other}`, text: `¿Qué pasa si bajo a 30 km/h en ${other}?` },
    { chip: 'Más verde', text: `¿Qué pasa si doy 10 s más de verde a ${main}?` },
  ] : []
}

export async function interpret(question: string, map: MapResponse, zoneId: string): Promise<Measure> {
  const q = norm(question)
  if (/semaforo|verde/.test(q)) {
    const tls = map.features.filter((f) => f.properties.kind === 'traffic_light').sort((a, b) => toLight(a) - toLight(b))[0]?.properties
    if (!tls) throw new Error('La zona no tiene semáforos intervenibles.')
    const light = await api.getTrafficLight(zoneId, tls.id)
    const street = mentioned(q, map)
    const green = light.phases.filter((f) => norm(f.description ?? '').includes('verde'))
    const phase = street ? green.find((f) => norm(f.description ?? '').includes(street)) : green[0]
    if (!phase) throw new Error('No identifiqué la fase. Elígela en el semáforo del mapa.')
    const extra = Number(q.match(/(\d+)\s*(s\b|seg)/)?.[1] ?? 10)
    const duration = Math.min(180, phase.duration_s + extra)
    return { label: `${phase.description}: ${phase.duration_s} → ${duration} s`, value: { type: 'TRAFFIC_LIGHT_TIMING', params: { tls_id: tls.id, phase_durations: [{ index: phase.index, duration_s: duration }] } } }
  }
  const wanted = mentioned(q, map)
  // Con una red real hay muchos tramos por calle: se toma el más cercano al cruce.
  const edge = wanted ? streetsOf(map).filter((f) => norm(shortName(f.properties.name!)) === wanted).sort((a, b) => toLight(a) - toLight(b))[0]?.properties : undefined
  if (!edge) throw new Error(`Indica la calle: ${[...new Set(streetsOf(map).sort((a, b) => toLight(a) - toLight(b)).map((f) => shortName(f.properties.name!)))].slice(0, 3).join(', ')}.`)
  const name = edge.name ?? edge.id
  if (/bus/.test(q)) {
    if (!edge.allows_bus_lane) throw new Error(`${name} no admite pista bus.`)
    return { label: `Pista solo bus en ${name}`, value: { type: 'BUS_LANE', params: { edge_id: edge.id, lane_index: 0 } } }
  }
  if (/cerr|cierr/.test(q)) return { label: `Cierre de pista derecha en ${name}`, value: { type: 'LANE_CLOSURE', params: { edge_id: edge.id, lane_index: 0 } } }
  const speed = Number(q.match(/(\d+)\s*km/)?.[1])
  if (speed >= 10 && speed <= 120) return { label: `${speed} km/h en ${name}`, value: { type: 'SPEED_LIMIT', params: { edge_ids: [edge.id], speed_kmh: speed } } }
  throw new Error('Puedo evaluar: pista solo bus, cierre de pista, velocidad (km/h) o más verde en el semáforo.')
}

/** ¿Es una pregunta para el asistente y no una orden para simular? */
export const isQuestion = (t: string) => /\?|^\s*(qu[eé]|c[oó]mo|por qu[eé]|cu[aá]l|d[oó]nde|cu[aá]nto|conviene|sirve|vale la pena)(?=\s|$|[,.;:!])/i.test(t)
