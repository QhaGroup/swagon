/* Backend simulado. Geometría APROXIMADA y cifras ficticias: no son resultados de SUMO. */
import type { Api, EdgeMetrics, Intervention, MapResponse, Run, Scenario, Comparison, Schedule, Zone, EdgeImpact } from './types'
const C: [number, number] = [-70.606011, -33.419875]
const edge = (id: string, name: string, coordinates: number[][], lanes: number) => ({
  type: 'Feature' as const, geometry: { type: 'LineString' as const, coordinates },
  properties: { kind: 'edge' as const, id, name, lanes, speed_kmh: 50, allows_bus_lane: lanes > 1 },
})
const extraLights: Record<string, { name: string; main: string; cross: string; edge: 'prov_w' | 'prov_e' | 'nueva_prov'; at: number[] }> = {
  demo_suecia: { name: 'Providencia / Suecia', main: 'Providencia', cross: 'Suecia', edge: 'prov_w', at: [-70.608091, -33.420766] },
  demo_nueva_suecia: { name: 'Nueva Providencia / Suecia', main: 'Nueva Providencia', cross: 'Suecia', edge: 'nueva_prov', at: [-70.607607, -33.421381] },
  demo_holanda: { name: 'Providencia / Holanda', main: 'Providencia', cross: 'Holanda', edge: 'prov_e', at: [-70.604247, -33.419308] },
}
// Trazado de calles tomado del mapa base (OpenStreetMap). Pistas y velocidades son supuestas.
const map: MapResponse = {
  zone: { id: 'demo', name: 'Providencia / Los Leones', bbox: [-70.6088, -33.4224, -70.6032, -33.4180], center: C },
  type: 'FeatureCollection',
  features: [
    edge('prov_w', 'Av. Providencia (poniente)', [[-70.60942, -33.42154], [-70.60909, -33.42134], [-70.60809, -33.42077], [-70.60758, -33.4205], [-70.60709, -33.4203], [-70.60663, -33.42012], [-70.60639, -33.42001], [-70.6063, -33.41997], [-70.60613, -33.41985], [-70.60602, -33.41976]], 3),
    edge('prov_e', 'Av. Providencia (oriente)', [[-70.60585, -33.4199], [-70.60425, -33.41931], [-70.60283, -33.41876]], 3),
    edge('nueva_prov', 'Av. Nueva Providencia', [[-70.60943, -33.42264], [-70.6083, -33.42187], [-70.60761, -33.42138], [-70.60702, -33.42094], [-70.60682, -33.42072], [-70.60657, -33.42038], [-70.60637, -33.42017], [-70.60622, -33.42007], [-70.60585, -33.4199]], 2),
    edge('leones_s', 'Av. Los Leones (sur)', [[-70.60464, -33.4232], [-70.60533, -33.4215], [-70.60562, -33.42067], [-70.60598, -33.41979], [-70.60613, -33.4195]], 2),
    { type: 'Feature', geometry: { type: 'Point', coordinates: [-70.60598, -33.41979] }, properties: { kind: 'traffic_light', id: 'J001311', name: 'Providencia / Los Leones', cycle_seconds: 90 } },
    ...Object.entries(extraLights).map(([id, l]) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: l.at }, properties: { kind: 'traffic_light' as const, id, name: l.name, cycle_seconds: 90 } })),
  ],
}
const zone: Zone = { id: 'demo', name: 'Providencia / Los Leones', demand_profile: 'Datos ficticios', bbox: map.zone.bbox, center: C, baseline_scenario_id: 'baseline-demo' }
const scenarios = new Map<string, Scenario & { schedule: Schedule }>()
const runs = new Map<string, { scenario: string; start: number }>()
let current: Schedule = 'morning_peak'
const wait = <T,>(v: T) => new Promise<T>((r) => setTimeout(() => r(structuredClone(v)), 150))
const load: Record<Schedule, number> = { morning_peak: 1, off_peak: 0.55, evening_peak: 0.9 }
const defs = [
  ['avg_travel_time', 'Tiempo de viaje', 's', 340, 'lower'],
  ['avg_waiting_time', 'Tiempo de espera', 's', 96, 'lower'],
  ['avg_queue_length', 'Cola promedio', 'm', 48, 'lower'],
  ['throughput', 'Viajes completados', 'veh', 1840, 'higher'],
  ['co2_total', 'Emisiones CO₂', 'kg', 498, 'lower'],
] as const

/* Modelo INVENTADO para la demo: solo busca que cada medida responda distinto y en un sentido creíble.
   congestion: situación actual · weight: peso en la zona · lanes: pistas · busRelief: cuánto ayuda sacar los buses del flujo. */
const streets = {
  prov_w: { congestion: 0.82, weight: 0.35, lanes: 3, busRelief: 0.38 },
  prov_e: { congestion: 0.5, weight: 0.25, lanes: 3, busRelief: 0.5 },
  nueva_prov: { congestion: 0.28, weight: 0.22, lanes: 2, busRelief: 0.44 },
  leones_s: { congestion: 0.62, weight: 0.18, lanes: 2, busRelief: 0.08 },
}
type StreetId = keyof typeof streets
const ids = Object.keys(streets) as StreetId[]
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))

function edgesFor(k: number, interventions: Intervention[]) {
  const demand = Object.fromEntries(ids.map((id) => [id, 1])) as Record<StreetId, number>
  const pace = { ...demand }
  const spill = (from: string, amount: number) => ids.forEach((id) => { if (id !== from) demand[id] *= 1 + amount })
  for (const i of interventions) {
    if (i.type === 'SPEED_LIMIT') {
      for (const id of i.params.edge_ids as StreetId[]) if (id in streets) {
        pace[id] *= (i.params.speed_kmh / 50) ** 0.6
        demand[id] *= 1 + (50 - i.params.speed_kmh) / 600
      }
    } else if (i.type === 'TRAFFIC_LIGHT_TIMING') {
      const green = (index: number) => i.params.phase_durations.find((p) => p.index === index)?.duration_s ?? 42
      const cycle = green(0) + green(2) + (i.params.phase_durations.find((p) => p.index === 1)?.duration_s ?? 3) + (i.params.phase_durations.find((p) => p.index === 3)?.duration_s ?? 3)
      const factor = (g: number) => (42 / 90 / (g / cycle)) ** 0.9 * (cycle / 90) ** 0.15
      const local = extraLights[i.params.tls_id]
      // Un semáforo secundario solo afecta a su calle, y menos que el cruce principal.
      if (local) demand[local.edge] *= factor(green(0)) ** 0.6
      else for (const id of ids) demand[id] *= factor(green(id === 'leones_s' ? 2 : 0))
    } else {
      const id = i.params.edge_id as StreetId
      if (!(id in streets)) continue
      const { lanes, busRelief } = streets[id]
      const lost = lanes / Math.max(0.6, lanes - 1)
      const kerb = i.params.lane_index === 0
      if (i.type === 'BUS_LANE') {
        demand[id] *= lost * (1 - busRelief * (kerb ? 1 : 0.7))
        spill(id, 0.02)
      } else {
        demand[id] *= lost * (kerb ? 1 : 1.06)
        spill(id, 0.07)
      }
    }
  }
  return ids.map((edge_id): EdgeMetrics => {
    const congestion = clamp(streets[edge_id].congestion * k * demand[edge_id], 0.03, 0.97)
    return { edge_id, congestion, mean_speed_kmh: Math.max(2, Math.round(50 * (1 - congestion) * pace[edge_id])), waiting_time_s: Math.round(700 * congestion) }
  })
}

/** Cambio relativo de cada indicador de la zona a partir de lo que pasa en las calles. */
function changesFor(k: number, interventions: Intervention[]) {
  const before = edgesFor(k, []), after = edgesFor(k, interventions)
  const zone = (f: (b: EdgeMetrics, a: EdgeMetrics) => number) => ids.reduce((sum, id, n) => sum + streets[id].weight * f(before[n], after[n]), 0)
  const delay = zone((_, a) => a.congestion) / zone((b) => b.congestion) - 1
  const time = zone((b, a) => b.mean_speed_kmh / a.mean_speed_kmh) - 1
  const slower = interventions.some((i) => i.type === 'SPEED_LIMIT' && i.params.speed_kmh < 50)
  return {
    avg_travel_time: clamp(0.45 * time, -0.35, 0.9),
    avg_waiting_time: clamp(0.9 * delay, -0.45, 1.2),
    avg_queue_length: clamp(1.2 * delay, -0.55, 1.5),
    throughput: clamp(-0.22 * delay, -0.3, 0.15),
    co2_total: clamp(0.35 * delay + (slower ? 0.02 : 0), -0.2, 0.4),
  }
}
/** Misma forma que el backend: puntaje 0-100 (50 = neutro) y calles afectadas. Cifras inventadas. */
function impactFor(k: number, interventions: Intervention[], metrics: Comparison['metrics']) {
  const before = edgesFor(k, []), after = edgesFor(k, interventions)
  const touched = interventions.flatMap((i) => i.type === 'SPEED_LIMIT' ? i.params.edge_ids : i.type === 'TRAFFIC_LIGHT_TIMING' ? [] : [i.params.edge_id])
  const edge_impacts: EdgeImpact[] = after.flatMap((a, n) => {
    const b = before[n], delta = Math.round((a.congestion - b.congestion) * 100) / 100
    if (Math.abs(delta) < 0.05) return []
    return [{ edge_id: a.edge_id, name: map.features.find((f) => f.properties.id === a.edge_id)?.properties.name ?? null, effect: delta > 0 ? 'worsened' as const : 'improved' as const,
      baseline_congestion: b.congestion, proposed_congestion: a.congestion, delta_congestion: delta, baseline_speed_kmh: b.mean_speed_kmh, proposed_speed_kmh: a.mean_speed_kmh,
      delta_speed_kmh: a.mean_speed_kmh - b.mean_speed_kmh, is_intervened: touched.includes(a.edge_id) }]
  }).sort((x, y) => Math.abs(y.delta_congestion) - Math.abs(x.delta_congestion))
  const gain = metrics.slice(0, 3).reduce((sum, m) => sum + clamp((m.improved ? 1 : -1) * Math.abs(m.delta_pct ?? 0), -20, 20), 0) / 3
  const score = Math.round(clamp(50 + gain * 2.5, 0, 100))
  const worsened_edges = edge_impacts.filter((e) => e.effect === 'worsened' && !e.is_intervened && e.delta_congestion >= 0.1).length
  return { edge_impacts, impact_score: {
    score, stars: score < 35 ? 1 : score < 45 ? 2 : score < 55 ? 3 : score < 70 ? 4 : 5,
    complexity: interventions.some((i) => i.type === 'BUS_LANE' || i.type === 'LANE_CLOSURE') ? 'medium' as const : 'low' as const,
    risk: worsened_edges === 0 ? 'low' as const : worsened_edges <= 2 ? 'medium' as const : 'high' as const, worsened_edges,
    rationale: edge_impacts.slice(0, 2).map((e) => `${e.name}: congestión ${e.delta_congestion > 0 ? '+' : ''}${Math.round(e.delta_congestion * 100)} puntos`),
  } }
}
const runInfo = (id: string): Run => {
  const r = runs.get(id)!
  const progress = Math.min(1, (Date.now() - r.start) / 4000)
  return { id, scenario_id: r.scenario, progress, status: progress < 1 ? 'RUNNING' : 'DONE', created_at: new Date(r.start).toISOString(), metrics: null }
}
export const mockApi: Api = {
  listZones: () => wait([zone]),
  getMap: () => wait(map),
  getCatalog: () => wait([
    { type: 'TRAFFIC_LIGHT_TIMING', label: 'Cambiar ciclo de semáforo', description: 'Modifica la duración de las fases.', target_kind: 'traffic_light', complexity: 'low' },
    { type: 'LANE_CLOSURE', label: 'Cerrar pista', description: 'Cierra una pista al tránsito.', target_kind: 'edge', complexity: 'medium' },
    { type: 'BUS_LANE', label: 'Pista exclusiva bus', description: 'Reserva una pista para buses.', target_kind: 'edge', complexity: 'medium' },
    { type: 'SPEED_LIMIT', label: 'Cambiar velocidad máxima', description: 'Modifica la velocidad de una calle.', target_kind: 'edge', complexity: 'low' },
  ]),
  getTrafficLight: (_zone, id) => wait({ id, name: extraLights[id]?.name ?? 'Providencia / Los Leones', cycle_seconds: 90, phases: [
    { index: 0, duration_s: 42, state: 'GGgrrr', description: `Verde ${extraLights[id]?.main ?? 'Providencia'}` },
    { index: 1, duration_s: 3, state: 'yyyrrr', description: `Amarillo ${extraLights[id]?.main ?? 'Providencia'}` },
    { index: 2, duration_s: 42, state: 'rrrGGg', description: `Verde ${extraLights[id]?.cross ?? 'Los Leones'}` },
    { index: 3, duration_s: 3, state: 'rrryyy', description: `Amarillo ${extraLights[id]?.cross ?? 'Los Leones'}` },
  ] }),
  createScenario: (b) => {
    const s = { id: `scn_${scenarios.size + 1}`, zone_id: b.zone_id, name: b.name, is_baseline: false, interventions: b.interventions, created_at: new Date().toISOString(), schedule: b.schedule ?? 'morning_peak' }
    scenarios.set(s.id, s)
    current = s.schedule
    return wait(s)
  },
  startRun: (scenario) => { const id = `run_${runs.size + 1}`; runs.set(id, { scenario, start: Date.now() }); return wait(runInfo(id)) },
  getRun: (id) => wait(runInfo(id)),
  getEdges: (runId) => {
    const s = scenarios.get(runs.get(runId)?.scenario ?? '')
    return wait(edgesFor(load[s?.schedule ?? current], s?.interventions ?? []))
  },
  getComparison: (id) => {
    const s = scenarios.get(id)!
    const k = load[s.schedule]
    const changes = changesFor(k, s.interventions)
    const metrics: Comparison['metrics'] = defs.map(([key, label, unit, v, better]) => {
      const baseline = Math.round(v * k), proposed = Math.round(baseline * (1 + changes[key])), delta = proposed - baseline
      return { key, label, unit, better, baseline, proposed, delta, delta_pct: Math.round((delta / baseline) * 1000) / 10, improved: better === 'lower' ? delta < 0 : delta > 0 }
    })
    return wait({ scenario: { id, zone_id: s.zone_id, name: s.name, interventions: s.interventions }, baseline_run_id: 'baseline', proposed_run_id: 'proposed', metrics, ...impactFor(k, s.interventions, metrics) })
  },
}
