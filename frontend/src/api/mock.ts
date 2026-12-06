/* Backend simulado. Geometría APROXIMADA y cifras ficticias: no son resultados de SUMO. */
import type { Api, EdgeMetrics, Intervention, MapResponse, Run, Scenario, Comparison, Schedule, Zone, EdgeImpact, TripAnalysis, TripGroup } from './types'
/* Zonas de demostración. Trazado de calles tomado del mapa base (OpenStreetMap); pistas, velocidades,
   semáforos secundarios y TODAS las cifras de tráfico son supuestas.
   congestion: situación actual · weight: peso en la zona · busRelief: cuánto ayuda sacar los buses del flujo. */
type Street = { name: string; line: number[][]; lanes: number; congestion: number; weight: number; busRelief: number }
type Light = { name: string; main: string; cross: string; at: number[]; edge?: string }
type Demo = { name: string; center: [number, number]; bbox: [number, number, number, number]; cross: string; scale: number; streets: Record<string, Street>; lights: Record<string, Light> }
const street = (name: string, lanes: number, congestion: number, weight: number, busRelief: number, line: number[][]): Street => ({ name, lanes, congestion, weight, busRelief, line })

const demos: Record<string, Demo> = {
  demo: {
    name: 'Providencia / Los Leones', center: [-70.606011, -33.419875], bbox: [-70.6088, -33.4224, -70.6032, -33.4180], cross: 'leones_s', scale: 1,
    streets: {
      prov_w: street('Av. Providencia (poniente)', 3, 0.82, 0.35, 0.38, [[-70.60942, -33.42154], [-70.60909, -33.42134], [-70.60809, -33.42077], [-70.60758, -33.4205], [-70.60709, -33.4203], [-70.60663, -33.42012], [-70.60639, -33.42001], [-70.6063, -33.41997], [-70.60613, -33.41985], [-70.60602, -33.41976]]),
      prov_e: street('Av. Providencia (oriente)', 3, 0.5, 0.25, 0.5, [[-70.60585, -33.4199], [-70.60425, -33.41931], [-70.60283, -33.41876]]),
      nueva_prov: street('Av. Nueva Providencia', 2, 0.28, 0.22, 0.44, [[-70.60943, -33.42264], [-70.6083, -33.42187], [-70.60761, -33.42138], [-70.60702, -33.42094], [-70.60682, -33.42072], [-70.60657, -33.42038], [-70.60637, -33.42017], [-70.60622, -33.42007], [-70.60585, -33.4199]]),
      leones_s: street('Av. Los Leones (sur)', 2, 0.62, 0.18, 0.08, [[-70.60464, -33.4232], [-70.60533, -33.4215], [-70.60562, -33.42067], [-70.60598, -33.41979], [-70.60613, -33.4195]]),
    },
    lights: {
      J001311: { name: 'Providencia / Los Leones', main: 'Providencia', cross: 'Los Leones', at: [-70.60598, -33.41979] },
      demo_suecia: { name: 'Providencia / Suecia', main: 'Providencia', cross: 'Suecia', edge: 'prov_w', at: [-70.608091, -33.420766] },
      demo_nueva_suecia: { name: 'Nueva Providencia / Suecia', main: 'Nueva Providencia', cross: 'Suecia', edge: 'nueva_prov', at: [-70.607607, -33.421381] },
      demo_holanda: { name: 'Providencia / Holanda', main: 'Providencia', cross: 'Holanda', edge: 'prov_e', at: [-70.604247, -33.419308] },
    },
  },
  'demo-centro': {
    name: 'Santiago Centro / Alameda', center: [-70.64901, -33.44335], bbox: [-70.6532, -33.4455, -70.6465, -33.4404], cross: 'estado', scale: 1.35,
    streets: {
      ala_pon: street('Alameda (poniente)', 3, 0.74, 0.36, 0.42, [[-70.64901, -33.44335], [-70.65129, -33.44389], [-70.65215, -33.444], [-70.65299, -33.4442]]),
      ala_ori: street('Alameda (oriente)', 3, 0.86, 0.34, 0.4, [[-70.64741, -33.44298], [-70.64767, -33.44304], [-70.64901, -33.44335]]),
      estado: street('Estado', 2, 0.58, 0.16, 0.1, [[-70.64939, -33.44047], [-70.64937, -33.44065], [-70.64922, -33.4418], [-70.64903, -33.44315], [-70.64901, -33.44335]]),
      san_antonio: street('San Antonio', 2, 0.41, 0.14, 0.2, [[-70.64804, -33.44047], [-70.64803, -33.44085], [-70.64767, -33.44304]]),
    },
    lights: {
      demo_centro_estado: { name: 'Alameda / Estado', main: 'Alameda', cross: 'Estado', at: [-70.64901, -33.44335] },
      demo_centro_san_antonio: { name: 'Alameda / San Antonio', main: 'Alameda', cross: 'San Antonio', edge: 'san_antonio', at: [-70.64767, -33.44304] },
    },
  },
  'demo-nunoa': {
    name: 'Ñuñoa / Irarrázaval', center: [-70.60896, -33.45371], bbox: [-70.6125, -33.4552, -70.6070, -33.4522], cross: 'varas', scale: 0.8,
    streets: {
      ira_pon: street('Av. Irarrázaval (poniente)', 2, 0.71, 0.45, 0.45, [[-70.60896, -33.45371], [-70.61112, -33.45341], [-70.61238, -33.45329]]),
      ira_ori: street('Av. Irarrázaval (oriente)', 2, 0.56, 0.3, 0.4, [[-70.60763, -33.45392], [-70.60896, -33.45371]]),
      varas: street('Av. Antonio Varas', 2, 0.66, 0.25, 0.1, [[-70.6093, -33.45241], [-70.60894, -33.4535], [-70.60896, -33.45371]]),
    },
    lights: {
      demo_nunoa_varas: { name: 'Irarrázaval / Antonio Varas', main: 'Irarrázaval', cross: 'Antonio Varas', at: [-70.60896, -33.45371] },
    },
  },
}

const mapOf = (id: string): MapResponse => {
  const d = demos[id]
  return {
    zone: { id, name: d.name, bbox: d.bbox, center: d.center, polygon: rect(d.bbox) }, type: 'FeatureCollection',
    features: [
      ...Object.entries(d.streets).map(([edgeId, s]) => ({ type: 'Feature' as const, geometry: { type: 'LineString' as const, coordinates: s.line }, properties: { kind: 'edge' as const, id: edgeId, name: s.name, lanes: s.lanes, speed_kmh: 50, allows_bus_lane: s.lanes > 1 } })),
      ...Object.entries(d.lights).map(([tls, l]) => ({ type: 'Feature' as const, geometry: { type: 'Point' as const, coordinates: l.at }, properties: { kind: 'traffic_light' as const, id: tls, name: l.name, cycle_seconds: 90 } })),
    ],
  }
}
/** Polígono de la zona (en la demo ficticia es el rectángulo del bbox, como en Providencia). */
const rect = ([w, s, e, n]: number[]) => ({ type: 'Polygon' as const, coordinates: [[[w, s], [e, s], [e, n], [w, n], [w, s]]] })
const zones: Zone[] = Object.entries(demos).map(([id, d]) => ({ id, name: d.name, demand_profile: 'Datos ficticios', bbox: d.bbox, center: d.center, polygon: rect(d.bbox), kind: 'curated' as const, status: 'READY' as const, baseline_scenario_id: `baseline-${id}` }))
const zoneOf = (scenarioId: string, saved?: { zone_id: string }) => saved?.zone_id ?? scenarioId.replace('baseline-', '')
const scenarios = new Map<string, Scenario & { schedule: Schedule }>()
const runs = new Map<string, { scenario: string; start: number }>()
let current: Schedule = 'morning_peak'
const wait = <T,>(v: T) => new Promise<T>((r) => setTimeout(() => r(structuredClone(v)), 150))
const load: Record<Schedule, number> = { morning_peak: 1, off_peak: 0.55, evening_peak: 0.9 }
/* El último valor es el ruido inventado entre réplicas (semiancho del IC 95% como fracción del valor base). */
const defs = [
  ['avg_travel_time', 'Tiempo de viaje', 's', 340, 'lower', 0.03],
  ['avg_waiting_time', 'Tiempo de espera', 's', 96, 'lower', 0.06],
  ['avg_queue_length', 'Cola promedio', 'm', 48, 'lower', 0.08],
  ['throughput', 'Viajes completados', 'veh', 1840, 'higher', 0.04],
  ['co2_total', 'Emisiones CO₂', 'kg', 498, 'lower', 0.05],
] as const
/** En la demo no hay réplicas reales: `method` va en null para no mostrar un método que no se aplicó (AGENTS.md). */
const method = null
const round1 = (v: number) => Math.round(v * 10) / 10
/** IC 95% inventado alrededor de un delta: significativo si no incluye el 0, como en el backend. */
const interval = (delta: number, half: number) => ({ low: round1(delta - half), high: round1(delta + half), significant: delta - half > 0 || delta + half < 0 })

/* Modelo INVENTADO para la demo: solo busca que cada medida responda distinto y en un sentido creíble. */
const clamp = (v: number, min: number, max: number) => Math.min(max, Math.max(min, v))

function edgesFor(zoneId: string, k: number, interventions: Intervention[]) {
  const { streets, lights, cross } = demos[zoneId]
  const ids = Object.keys(streets)
  const demand: Record<string, number> = Object.fromEntries(ids.map((id) => [id, 1]))
  const pace = { ...demand }
  const spill = (from: string, amount: number) => ids.forEach((id) => { if (id !== from) demand[id] *= 1 + amount })
  for (const i of interventions) {
    if (i.type === 'SPEED_LIMIT') {
      for (const id of i.params.edge_ids) if (id in streets) {
        pace[id] *= (i.params.speed_kmh / 50) ** 0.6
        demand[id] *= 1 + (50 - i.params.speed_kmh) / 600
      }
    } else if (i.type === 'TRAFFIC_LIGHT_TIMING') {
      const green = (index: number) => i.params.phase_durations.find((p) => p.index === index)?.duration_s ?? 42
      const cycle = green(0) + green(2) + (i.params.phase_durations.find((p) => p.index === 1)?.duration_s ?? 3) + (i.params.phase_durations.find((p) => p.index === 3)?.duration_s ?? 3)
      const factor = (g: number) => (42 / 90 / (g / cycle)) ** 0.9 * (cycle / 90) ** 0.15
      const local = lights[i.params.tls_id]?.edge
      // Un semáforo secundario solo afecta a su calle, y menos que el cruce principal.
      if (local) demand[local] *= factor(green(0)) ** 0.6
      else for (const id of ids) demand[id] *= factor(green(id === cross ? 2 : 0))
    } else {
      const id = i.params.edge_id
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
function changesFor(zoneId: string, k: number, interventions: Intervention[]) {
  const before = edgesFor(zoneId, k, []), after = edgesFor(zoneId, k, interventions)
  const { streets } = demos[zoneId]
  const ids = Object.keys(streets)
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
function impactFor(zoneId: string, k: number, interventions: Intervention[], metrics: Comparison['metrics']) {
  const before = edgesFor(zoneId, k, []), after = edgesFor(zoneId, k, interventions)
  const touched = interventions.flatMap((i) => i.type === 'SPEED_LIMIT' ? i.params.edge_ids : i.type === 'TRAFFIC_LIGHT_TIMING' ? [] : [i.params.edge_id])
  const edge_impacts: EdgeImpact[] = after.flatMap((a, n) => {
    const b = before[n], delta = Math.round((a.congestion - b.congestion) * 100) / 100
    if (Math.abs(delta) < 0.05) return []
    return [{ edge_id: a.edge_id, name: demos[zoneId].streets[a.edge_id].name, effect: delta > 0 ? 'worsened' as const : 'improved' as const,
      baseline_congestion: b.congestion, proposed_congestion: a.congestion, delta_congestion: delta, baseline_speed_kmh: b.mean_speed_kmh, proposed_speed_kmh: a.mean_speed_kmh,
      delta_speed_kmh: a.mean_speed_kmh - b.mean_speed_kmh, is_intervened: touched.includes(a.edge_id) }]
  }).sort((x, y) => Math.abs(y.delta_congestion) - Math.abs(x.delta_congestion))
  // Como el backend: un cambio que no se distingue del ruido aporta 0.
  const gain = metrics.slice(0, 3).reduce((sum, m) => sum + (m.significant === false ? 0 : clamp((m.improved ? 1 : -1) * Math.abs(m.delta_pct ?? 0), -20, 20)), 0) / 3
  const score = Math.round(clamp(50 + gain * 2.5, 0, 100))
  const worsened_edges = edge_impacts.filter((e) => e.effect === 'worsened' && !e.is_intervened && e.delta_congestion >= 0.1).length
  return { edge_impacts, impact_score: {
    score, stars: score < 35 ? 1 : score < 45 ? 2 : score < 55 ? 3 : score < 70 ? 4 : 5,
    complexity: interventions.some((i) => i.type === 'BUS_LANE' || i.type === 'LANE_CLOSURE') ? 'medium' as const : 'low' as const,
    risk: worsened_edges === 0 ? 'low' as const : worsened_edges <= 2 ? 'medium' as const : 'high' as const, worsened_edges,
    rationale: edge_impacts.slice(0, 2).map((e) => `${e.name}: congestión ${e.delta_congestion > 0 ? '+' : ''}${Math.round(e.delta_congestion * 100)} puntos`),
  } }
}
/** Misma forma que `trip_analysis`: mismos vehículos antes y después, con IC 95% del promedio. Cifras inventadas. */
function tripsFor(zoneId: string, k: number, interventions: Intervention[], metrics: Comparison['metrics']): TripAnalysis {
  const travel = metrics.find((m) => m.key === 'avg_travel_time')!, done = metrics.find((m) => m.key === 'throughput')!
  const before = edgesFor(zoneId, k, []), after = edgesFor(zoneId, k, interventions)
  const paired = Math.round(Math.min(done.baseline, done.proposed) * 0.9)
  const group = (key: string, label: string, share: number, mean: number, noise: number): TripGroup => {
    const ci = interval(mean, travel.baseline * noise)
    return { key, label, paired_trips: Math.round(paired * share), mean_delta_s: round1(mean), median_delta_s: Math.round(mean * 0.6), median_delta_pct: round1((mean * 60) / travel.baseline),
      share_worse: Math.round(clamp(0.18 + mean / 400, 0.02, 0.8) * 100) / 100, share_better: Math.round(clamp(0.18 - mean / 400, 0.02, 0.8) * 100) / 100,
      mean_delta_ci95_low_s: ci.low, mean_delta_ci95_high_s: ci.high, mean_delta_significant: ci.significant }
  }
  const all = group('all', 'Todos', 1, travel.delta, 0.04)
  const streets = Object.values(demos[zoneId].streets).map((st, n) => group(`street:${st.name}`, `Salen de ${st.name}`, st.weight, travel.delta + (after[n].congestion - before[n].congestion) * 200, 0.09))
  const { key: _key, label: _label, ...summary } = all
  return { ...summary, lost_trips: Math.max(0, -done.delta), new_trips: Math.max(0, done.delta), warnings: [],
    groups: [group('car', 'Autos', 0.97, travel.delta, 0.04), group('bus', 'Buses', 0.03, travel.delta * 1.3, 0.25), ...streets] }
}
const runInfo = (id: string): Run => {
  const r = runs.get(id)!
  const progress = Math.min(1, (Date.now() - r.start) / 4000)
  return { id, scenario_id: r.scenario, progress, status: progress < 1 ? 'RUNNING' : 'DONE', created_at: new Date(r.start).toISOString(), metrics: null }
}
export const mockApi: Api = {
  listZones: () => wait(zones),
  getMap: (zoneId) => wait(mapOf(zoneId)),
  listPresets: () => wait([]),
  getCatalog: () => wait([
    { type: 'TRAFFIC_LIGHT_TIMING', label: 'Cambiar ciclo de semáforo', description: 'Modifica la duración de las fases.', target_kind: 'traffic_light', complexity: 'low' },
    { type: 'LANE_CLOSURE', label: 'Cerrar pista', description: 'Cierra una pista al tránsito.', target_kind: 'edge', complexity: 'medium' },
    { type: 'BUS_LANE', label: 'Pista exclusiva bus', description: 'Reserva una pista para buses.', target_kind: 'edge', complexity: 'medium' },
    { type: 'SPEED_LIMIT', label: 'Cambiar velocidad máxima', description: 'Modifica la velocidad de una calle.', target_kind: 'edge', complexity: 'low' },
  ]),
  getTrafficLight: (zoneId, id) => {
    const l = demos[zoneId].lights[id]
    return wait({ id, name: l.name, cycle_seconds: 90, phases: [
      { index: 0, duration_s: 42, state: 'GGgrrr', description: `Verde ${l.main}` },
      { index: 1, duration_s: 3, state: 'yyyrrr', description: `Amarillo ${l.main}` },
      { index: 2, duration_s: 42, state: 'rrrGGg', description: `Verde ${l.cross}` },
      { index: 3, duration_s: 3, state: 'rrryyy', description: `Amarillo ${l.cross}` },
    ] })
  },
  createScenario: (b) => {
    const s = { id: `scn_${scenarios.size + 1}`, zone_id: b.zone_id, name: b.name, is_baseline: false, is_preset: false, interventions: b.interventions, created_at: new Date().toISOString(), schedule: b.schedule ?? 'morning_peak' }
    scenarios.set(s.id, s)
    current = s.schedule
    return wait(s)
  },
  startRun: (scenario) => { const id = `run_${runs.size + 1}`; runs.set(id, { scenario, start: Date.now() }); return wait(runInfo(id)) },
  getRun: (id) => wait(runInfo(id)),
  getEdges: (runId) => {
    const scenarioId = runs.get(runId)?.scenario ?? ''
    const s = scenarios.get(scenarioId)
    return wait(edgesFor(zoneOf(scenarioId, s), load[s?.schedule ?? current], s?.interventions ?? []))
  },
  askAssistant: () => Promise.reject(new Error('El asistente del servidor no está en la versión de demostración.')),
  getReport: () => Promise.reject(new Error('El informe del servidor no está en la versión de demostración.')),
  getComparison: (id) => {
    const s = scenarios.get(id)!
    const k = load[s.schedule]
    const changes = changesFor(s.zone_id, k, s.interventions)
    const metrics: Comparison['metrics'] = defs.map(([key, label, unit, v, better, noise]) => {
      // Tiempos y colas son parecidos entre zonas; viajes y emisiones crecen con el tamaño.
      const baseline = Math.round(v * k * (key === 'throughput' || key === 'co2_total' ? demos[s.zone_id].scale : 1)), proposed = Math.round(baseline * (1 + changes[key])), delta = proposed - baseline
      const ci = interval(delta, baseline * noise)
      return { key, label, unit, better, baseline, proposed, delta, delta_pct: Math.round((delta / baseline) * 1000) / 10, improved: better === 'lower' ? delta < 0 : delta > 0,
        ci95_low: ci.low, ci95_high: ci.high, significant: ci.significant }
    })
    return wait({ scenario: { id, zone_id: s.zone_id, name: s.name, interventions: s.interventions }, baseline_run_id: 'baseline', proposed_run_id: 'proposed', metrics,
      ...impactFor(s.zone_id, k, s.interventions, metrics), trip_analysis: tripsFor(s.zone_id, k, s.interventions, metrics), method })
  },
}
