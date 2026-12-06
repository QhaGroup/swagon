// @vitest-environment happy-dom
/* Contrato 0.6.0: un cambio que el backend marca como ruido no se presenta como mejora ni empeora. */
import { describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

vi.mock('../report', () => ({ deliverReport: vi.fn() }))
vi.mock('../api', () => ({ isMock: false, api: { getRun: async (id: string) => ({ id, status: 'DONE' }) } }))
const { ciText, methodText, toneOf, NOISE } = await import('../significance')
const { caveats } = await import('../conclusion')
const { Results } = await import('../components/ui')
const { MetricBars, MetricTable, GroupTable } = await import('../components/charts')
const Dossier = (await import('../components/Dossier')).Dossier as unknown as React.ComponentType<Record<string, unknown>>
const { mockApi } = await import('../api/mock')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const metric = (key: string, baseline: number, proposed: number, significant: boolean | null, ci: [number, number] | null = null) =>
  ({ key, label: key, unit: 's', better: 'lower', baseline, proposed, delta: proposed - baseline, delta_pct: Math.round(((proposed - baseline) / baseline) * 1000) / 10,
    improved: proposed < baseline, ci95_low: ci?.[0] ?? null, ci95_high: ci?.[1] ?? null, significant }) as never
const method = { replications: 12, confidence: 0.95, warmup_s: 900, measure_s: 1800, cooldown_s: 900 }
const trip = (significant: boolean | null) => ({ paired_trips: 100, lost_trips: 0, new_trips: 0, median_delta_s: 2, mean_delta_s: 3.5, median_delta_pct: 1, share_worse: 0.2, share_better: 0.1, warnings: [],
  mean_delta_ci95_low_s: significant ? 1.2 : -2.1, mean_delta_ci95_high_s: significant ? 5.8 : 9.1, mean_delta_significant: significant,
  groups: [{ key: 'street:Lota', label: 'Salen de Lota', paired_trips: 20, median_delta_s: 4, mean_delta_s: 6, median_delta_pct: 2, share_worse: 0.3, share_better: 0.1,
    mean_delta_ci95_low_s: -3, mean_delta_ci95_high_s: 15, mean_delta_significant: false }] }) as never

const render = async (node: React.ReactNode) => {
  const el = document.createElement('div'); document.body.append(el)
  await act(async () => { createRoot(el).render(node) })
  return el
}

describe('textos de significancia', () => {
  it('IC 95% con signo y coma decimal; pasa a minutos si algún extremo supera 60 s', () => {
    expect(ciText(1.2, 5.8, 's')).toBe('IC 95%: +1,2 a +5,8 s')
    expect(ciText(-2.5, 0.4, 'm')).toBe('IC 95%: −2,5 a +0,4 m')
    expect(ciText(-30, 90, 's')).toBe('IC 95%: −0,5 a +1,5 min')
    expect(ciText(null, 3, 's')).toBeNull()
  })
  it('describe el método y nada en runs antiguos', () => {
    expect(methodText(method)).toBe('12 réplicas · IC 95% · 30 min medidos tras 15 min de calentamiento')
    expect(methodText(null)).toBeNull()
    expect(methodText(undefined)).toBeNull()
  })
  it('el ruido es gris; null se comporta como antes', () => {
    expect(toneOf(metric('a', 100, 110, false))).toBe('noise')
    expect(toneOf(metric('a', 100, 110, true))).toBe('bad')
    expect(toneOf(metric('a', 100, 90, null))).toBe('good')
  })
  it('no contrasta "el promedio mejora pero hay calles que empeoran" si el promedio es ruido', () => {
    const impacts = [{ effect: 'worsened' }] as never
    expect(caveats([metric('avg_travel_time', 100, 95, true)], impacts).join()).toContain('El promedio de la zona mejora')
    expect(caveats([metric('avg_travel_time', 100, 95, false)], impacts).join()).not.toContain('mejora')
  })
})

describe('componentes con significancia', () => {
  it('la tabla de indicadores no colorea el ruido ni lo cuenta como mejora', async () => {
    const el = await render(<Results metrics={[metric('avg_travel_time', 100, 95, false), metric('co2_total', 100, 110, true, [4, 16])]} />)
    expect(el.textContent).toContain('Mejoran: 0 · Empeoran: 1 · Sin cambio: 0 · Dentro del ruido: 1')
    expect(el.textContent).toContain(NOISE)
    expect(el.querySelector('tbody tr:first-child td:last-child')?.className).toBe('noise')
    expect(el.querySelector('tbody tr:last-child td:last-child')?.getAttribute('title')).toBe('IC 95%: +4 a +16 s')
  })
  it('barras e indicadores: el ruido va en gris con su IC; lo significativo trae su IC', async () => {
    const ms = [metric('avg_travel_time', 150, 153, false, [-2, 8]), metric('co2_total', 100, 110, true, [4, 16])]
    const bars = await render(<MetricBars metrics={ms} />)
    const [noise, real] = [...bars.querySelectorAll('li')]
    expect(noise.querySelector('b')?.textContent).toBe('≈ ruido')
    expect(noise.querySelector('i')?.className).toBe('noise')
    expect(real.querySelector('b')?.className).toBe('bad')
    expect(real.textContent).toContain('IC 95%: +4 a +16 s')
    const table = await render(<MetricTable metrics={ms} />)
    expect(table.querySelector('tbody tr:first-child td:last-child')?.className).toBe('noise')
  })
  it('grupos: columna de promedio con IC solo si el backend la trae', async () => {
    const t = trip(false) as unknown as { groups: never[] }
    const el = await render(<GroupTable groups={t.groups} />)
    expect(el.querySelector('tbody td.noise')?.textContent).toContain('≈ ruido')
    const old = await render(<GroupTable groups={[{ ...(t.groups[0] as object), mean_delta_significant: null, mean_delta_ci95_low_s: null, mean_delta_ci95_high_s: null }] as never} />)
    expect(old.textContent).not.toContain('Promedio')
  })
  it('expediente: decisión "sin diferencia", viaje a viaje con IC y método; nada inventado en runs antiguos', async () => {
    const comparison = { baseline_run_id: 'run_a', proposed_run_id: 'run_b', metrics: [metric('avg_travel_time', 150, 153, false, [-2, 8])], edge_impacts: [],
      impact_score: { score: 50, risk: 'low', complexity: 'low', rationale: [] }, trip_analysis: trip(false), method }
    const result = { id: 'scn_1', title: 'T', period: 'morning_peak', comparison, measures: [], baseline: [], proposed: [] }
    const props = { result, zoneName: 'Z', periodLabel: 'P', verdict: 'Sin cambio relevante', tone: '' as const, conflict: false, conclusion: '', perTrip: -3.5, hours: -0.1,
      better: 0, worse: 0, streetFilter: 'all' as const, onFilter: () => {}, view: 'changes', onSelect: () => {}, social: { worse: [], better: [] }, servicesTotal: 0,
      warnings: [], sectra: '', rivals: [], onPick: () => {}, onSuggest: null, onPrint: () => {} }
    const sum = await render(<Dossier {...props} tab="resumen" noisy perTripCi="IC 95%: −2,1 a +9,1 s" />)
    expect(sum.querySelector('.dz-impact')?.className).toContain('flat')
    expect(sum.textContent).toContain(NOISE)
    expect(sum.textContent).toContain('12 réplicas · IC 95% · 30 min medidos tras 15 min de calentamiento')
    const trips = await render(<Dossier {...props} tab="viajes" />)
    expect(trips.textContent).toContain('Promedio por viaje: +3,5 s · sin diferencia distinguible del ruido (IC 95%: −2,1 a +9,1 s)')
    const old = await render(<Dossier {...props} tab="metodo" result={{ ...result, comparison: { ...comparison, method: null } }} />)
    expect(old.textContent).not.toContain('réplicas')
  })
})

describe('mock (contrato 0.6.0)', () => {
  it('trae IC, significancia y viaje a viaje (sin método: no simula), con casos dentro del ruido', async () => {
    const s = await mockApi.createScenario({ zone_id: 'demo', name: 'x', interventions: [{ type: 'TRAFFIC_LIGHT_TIMING', params: { tls_id: 'J001311', phase_durations: [{ index: 0, duration_s: 52 }] } }] })
    const c = await mockApi.getComparison(s.id)
    expect(c.method).toBeNull()
    for (const m of c.metrics) expect(m.ci95_low! <= m.delta && m.delta <= m.ci95_high!).toBe(true)
    expect(c.metrics.some((m) => m.significant === false)).toBe(true)
    expect(c.trip_analysis?.mean_delta_significant).toBe(false)
    expect(c.trip_analysis?.groups.some((g) => g.label.startsWith('Salen de '))).toBe(true)
  })
})
