/* Contraste con el backend real: si simulation-api no está levantada, estas pruebas se omiten. */
import { describe, expect, it } from 'vitest'
import { nearbyFrom } from '../map/context'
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
    const out = nearbyFrom([{ name: 'Punto en la calle', subclass: 'school', coordinates: line[0] }], [line])
    expect(out[0]?.metres).toBeLessThan(1)
  })
})
