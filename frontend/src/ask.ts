/* Intérprete SIMULADO por reglas: convierte una pregunta en medidas del contrato. Reemplazar por la IA cuando exista. */
import { api, type Intervention, type MapResponse } from './api'

export type Measure = { label: string; value: Intervention }

export const examples = [
  '¿Qué pasa si dejo una pista solo bus en Providencia?',
  '¿Qué pasa si bajo a 30 km/h en Los Leones?',
  '¿Qué pasa si doy 10 s más de verde a Providencia?',
]

const norm = (s: string) => s.toLowerCase().normalize('NFD').replace(/\p{M}/gu, '')

export async function interpret(question: string, map: MapResponse): Promise<Measure> {
  const q = norm(question)
  if (/semaforo|verde/.test(q)) {
    const tls = map.features.find((f) => f.properties.kind === 'traffic_light')?.properties
    if (!tls) throw new Error('La zona no tiene semáforos intervenibles.')
    const light = await api.getTrafficLight(tls.id)
    const street = /leones/.test(q) ? 'leones' : 'providencia'
    const phase = light.phases.find((f) => { const d = norm(f.description ?? ''); return d.includes('verde') && d.includes(street) })
    if (!phase) throw new Error('No identifiqué la fase. Elígela en el semáforo del mapa.')
    const extra = Number(q.match(/(\d+)\s*(s\b|seg)/)?.[1] ?? 10)
    const duration = Math.min(180, phase.duration_s + extra)
    return { label: `${phase.description}: ${phase.duration_s} → ${duration} s`, value: { type: 'TRAFFIC_LIGHT_TIMING', params: { tls_id: tls.id, phase_durations: [{ index: phase.index, duration_s: duration }] } } }
  }
  const wanted = /leones/.test(q) ? 'leones' : /nueva providencia/.test(q) ? 'nueva providencia' : /providencia/.test(q) ? 'providencia' : null
  const edge = wanted ? map.features.find((f) => f.properties.kind === 'edge' && norm(f.properties.name ?? '').includes(wanted))?.properties : undefined
  if (!edge) throw new Error('Indica la calle: Providencia, Nueva Providencia o Los Leones.')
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
