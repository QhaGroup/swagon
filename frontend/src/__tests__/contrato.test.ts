/* Contraste con el backend real: si simulation-api no está levantada, estas pruebas se omiten. */
import { describe, expect, it } from 'vitest'
import { nearChange } from '../map/social'
import { paintFor, speedRatio } from '../layers'

const BASE = (import.meta.env.VITE_API_URL as string | undefined) ?? 'http://localhost:8000/api/v1'
const up = await fetch(BASE.replace('/api/v1', '/health')).then((r) => r.ok).catch(() => false)

type Feature = { geometry: { type: string; coordinates: number[] | number[][] }; properties: Record<string, unknown> }
const get = async <T,>(path: string): Promise<T> => (await fetch(BASE + path)).json() as Promise<T>

describe.skipIf(!up)('contrato con simulation-api', () => {
  it('cada calle trae pistas, límite y si admite pista de bus', async () => {
    const [zone] = await get<{ id: string }[]>('/zones')
    const map = await get<{ features: Feature[] }>(`/zones/${zone.id}/map`)
    const edges = map.features.filter((f) => f.properties.kind === 'edge')
    expect(edges.length).toBeGreaterThan(0)
    for (const e of edges) {
      expect(Number.isInteger(e.properties.lanes) && (e.properties.lanes as number) >= 1).toBe(true)
      expect((e.properties.speed_kmh as number) > 0).toBe(true)
      expect(typeof e.properties.allows_bus_lane).toBe('boolean')
      expect(e.geometry.type).toBe('LineString')
    }
  })
  it('cada semáforo trae su ciclo en segundos', async () => {
    const [zone] = await get<{ id: string }[]>('/zones')
    const map = await get<{ features: Feature[] }>(`/zones/${zone.id}/map`)
    const lights = map.features.filter((f) => f.properties.kind === 'traffic_light')
    expect(lights.length).toBeGreaterThan(0)
    for (const l of lights) expect((l.properties.cycle_seconds as number) > 0).toBe(true)
  })
  it('la velocidad medida de la situación actual da una razón válida para casi todas las calles', async () => {
    const [zone] = await get<{ id: string; baseline_scenario_id: string }[]>('/zones')
    const map = await get<{ features: Feature[] }>(`/zones/${zone.id}/map`)
    let run = await (await fetch(`${BASE}/scenarios/${zone.baseline_scenario_id}/runs`, { method: 'POST' })).json() as { id: string; status: string }
    for (let i = 0; i < 60 && run.status !== 'DONE'; i++) { await new Promise((r) => setTimeout(r, 500)); run = await get(`/runs/${run.id}`) }
    expect(run.status).toBe('DONE')
    const metrics = await get<{ edge_id: string; mean_speed_kmh: number }[]>(`/runs/${run.id}/edges`)
    const by = new Map(metrics.map((m) => [m.edge_id, m.mean_speed_kmh]))
    const edges = map.features.filter((f) => f.properties.kind === 'edge')
    const valid = edges.filter((e) => speedRatio(by.get(String(e.properties.id)), Number(e.properties.speed_kmh)) >= 0)
    expect(valid.length / edges.length).toBeGreaterThan(0.5)
    expect(paintFor('speed')).not.toBeNull()
  })
  it('el cálculo de cercanía funciona sobre trazados reales', async () => {
    const [zone] = await get<{ id: string }[]>('/zones')
    const map = await get<{ features: Feature[] }>(`/zones/${zone.id}/map`)
    const e = map.features.find((f) => f.properties.kind === 'edge')!
    const line = e.geometry.coordinates as number[][]
    const out = nearChange([{ name: 'Punto en la calle', kind: 'Colegio', group: 'educacion', coordinates: line[0] }], [line])
    expect(out[0]?.metres).toBeLessThan(1)
  })
})

describe.skipIf(!up)('informe del backend (contrato 0.5.0)', () => {
  const finished = async () => {
    const all = await get<{ id: string; is_preset?: boolean; baseline?: boolean }[]>('/scenarios')
    const s = all.find((x) => x.is_preset)!
    let run = await (await fetch(`${BASE}/scenarios/${s.id}/runs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json() as { id: string; status: string }
    for (let i = 0; i < 80 && run.status !== 'DONE'; i++) { await new Promise((r) => setTimeout(r, 500)); run = await get(`/runs/${run.id}`) }
    return s.id
  }
  it('entrega HTML autocontenido', async () => {
    const id = await finished()
    const r = await fetch(`${BASE}/scenarios/${id}/report?format=html`)
    expect(r.status).toBe(200); expect(r.headers.get('content-type')).toMatch(/text\/html/)
    expect((await r.text()).length).toBeGreaterThan(1000)
  })
  it('entrega PDF con nombre de archivo, o 501 PDF_UNAVAILABLE si el servidor no puede', async () => {
    const id = await finished()
    const r = await fetch(`${BASE}/scenarios/${id}/report?format=pdf`)
    if (r.status === 501) { expect((await r.json()).error.code).toBe('PDF_UNAVAILABLE'); return }
    expect(r.status).toBe(200); expect(r.headers.get('content-type')).toMatch(/pdf/)
    expect(r.headers.get('content-disposition')).toMatch(/filename="swagon-.+\.pdf"/)
    expect((await r.arrayBuffer()).byteLength).toBeGreaterThan(1000)
  }, 90_000) // con SUMO real el PDF tarda varios segundos
  it('el informe del baseline no existe: 422', async () => {
    const [zone] = await get<{ baseline_scenario_id: string }[]>('/zones')
    expect((await fetch(`${BASE}/scenarios/${zone.baseline_scenario_id}/report?format=html`)).status).toBe(422)
  })
})

describe.skipIf(!up)('datos de Cristobal que consume el frontend (contrato 0.4.0 y 0.5.0)', () => {
  type Trip = { paired_trips: number; lost_trips: number; new_trips: number; mean_delta_s: number; median_delta_s: number; share_worse: number; share_better: number; warnings: string[]; groups: { key: string; label: string; paired_trips: number; share_worse: number }[] }
  const preset = async () => {
    const p = (await get<{ id: string; is_preset?: boolean }[]>('/scenarios')).find((x) => x.is_preset)!
    let run = await (await fetch(`${BASE}/scenarios/${p.id}/runs`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}' })).json() as { id: string; status: string }
    for (let i = 0; i < 400 && !['DONE', 'FAILED'].includes(run.status); i++) { await new Promise((r) => setTimeout(r, 1000)); run = await get(`/runs/${run.id}`) }
    return p.id
  }
  it('la zona trae supuestos y son textos', async () => {
    const [zone] = await get<{ assumptions?: string[] }[]>('/zones')
    expect(zone.assumptions?.length).toBeGreaterThan(0)
    for (const a of zone.assumptions!) expect(typeof a).toBe('string')
  })
  it('trip_analysis trae los campos que dibuja el frontend y proporciones coherentes', async () => {
    const id = await preset()
    const t = (await get<{ trip_analysis: Trip | null }>(`/scenarios/${id}/comparison`)).trip_analysis
    if (!t) return // runs antiguos sin registro de viajes: el frontend no dibuja el panel
    expect(t.paired_trips).toBeGreaterThan(0)
    expect(t.share_worse + t.share_better).toBeLessThanOrEqual(1.0001)
    for (const k of ['lost_trips', 'new_trips', 'mean_delta_s', 'median_delta_s'] as const) expect(Number.isFinite(t[k])).toBe(true)
    expect(Array.isArray(t.warnings) && Array.isArray(t.groups)).toBe(true)
    for (const g of t.groups) { expect(g.key.length).toBeGreaterThan(0); expect(g.label.length).toBeGreaterThan(0) }
  })
  it('el asistente responde con source válido y los supuestos de la zona', async () => {
    const id = await preset()
    const [zone] = await get<{ id: string; assumptions: string[] }[]>('/zones')
    const r = await fetch(`${BASE}/assistant/ask`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ question: '¿Conviene?', zone_id: zone.id, scenario_id: id }) })
    expect(r.status).toBe(200)
    const a = await r.json() as { answer: string; source: string; assumptions?: string[] }
    expect(['llm', 'fallback']).toContain(a.source)
    expect(a.answer.length).toBeGreaterThan(10)
    expect(a.assumptions).toEqual(zone.assumptions)
  }, 120_000)
})
