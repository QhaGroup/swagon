// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { act, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'

const deliverReport = vi.fn(async () => null)
const getRun = vi.fn(async (id: string) => ({ id, status: 'DONE', started_at: '2026-12-06T07:00:00Z', finished_at: '2026-12-06T07:01:04Z' }))
vi.mock('../report', () => ({ deliverReport: (...a: unknown[]) => (deliverReport as (...x: unknown[]) => unknown)(...a) }))
vi.mock('../api', () => ({ isMock: false, api: { getRun: (id: string) => getRun(id) } }))
const mod = await import('../components/Dossier')
const Dossier = mod.Dossier as unknown as ComponentType<Record<string, unknown>>
const { dossierTabs } = mod

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const metric = (key: string, label: string, baseline: number, proposed: number, improved: boolean) =>
  ({ key, label, unit: 's', better: 'lower', baseline, proposed, delta: proposed - baseline, delta_pct: Math.round(((proposed - baseline) / baseline) * 1000) / 10, improved })
const impact = (id: string, name: string, effect: string, d: number) =>
  ({ edge_id: id, name, effect, delta_congestion: d, baseline_speed_kmh: 30, proposed_speed_kmh: 25, baseline_congestion: 0.4, proposed_congestion: 0.4 + d, delta_speed_kmh: -5, is_intervened: id === 'a' })
const comparison = {
  baseline_run_id: 'run_aaaaaaaa1111', proposed_run_id: 'run_bbbbbbbb2222',
  metrics: [metric('avg_travel_time', 'Tiempo de viaje promedio', 150, 153, false)],
  edge_impacts: [impact('a', 'Andrés Bello', 'worsened', 0.12), impact('b', 'Los Leones', 'improved', -0.08)],
  impact_score: { score: 48, risk: 'low', complexity: 'medium', rationale: ['Afecta una sola calle'] },
  trip_analysis: { paired_trips: 100, lost_trips: 5, new_trips: 0, median_delta_s: 0, mean_delta_s: 2, median_delta_pct: 0, share_worse: 0.2, share_better: 0.1, warnings: [],
    groups: [{ key: 'car', label: 'Autos', paired_trips: 80, median_delta_s: 1, mean_delta_s: 2, median_delta_pct: 1, share_worse: 0.25, share_better: 0.1 }] },
} as never
const edge = (id: string, congestion: number) => ({ edge_id: id, mean_speed_kmh: 20, waiting_time_s: 1, congestion })
const result = { id: 'scn-12345678', title: 'Prueba', period: 'morning_peak', comparison, measures: ['Pista bus en Andrés Bello'], baseline: [edge('x', 0.1), edge('y', 0.8)], proposed: [edge('x', 0.6), edge('y', 0.8)] }
const props = { tab: 'resumen', result, zoneName: 'Zona', periodLabel: 'Punta', verdict: 'Sin cambio relevante', tone: '' as const, conflict: false, conclusion: 'Conclusión',
  perTrip: -3, hours: -0.1, better: 1, worse: 1, streetFilter: 'all' as const, onFilter: vi.fn(), view: 'changes', onSelect: vi.fn(), social: { worse: [], better: [] }, servicesTotal: 0,
  warnings: ['Aviso uno'], sectra: '', rivals: [], onPick: vi.fn(), onSuggest: null, onPrint: vi.fn() }
const mount = async (extra: object = {}) => {
  const el = document.createElement('div'); document.body.append(el)
  await act(async () => { createRoot(el).render(<Dossier {...props} {...extra} />) })
  return el
}
const titles = (el: HTMLElement) => [...el.querySelectorAll('.dz-sec h4')].map((h) => h.textContent)

describe('pestañas del resultado', () => {
  it('ofrece las pestañas en orden, y «Viajes» solo si hay análisis viaje a viaje', () => {
    expect(dossierTabs(true, 0).map(([, l]) => l)).toEqual(['Resumen', 'Impacto', 'Viajes', 'Calles', 'Social', 'Método', 'Informe'])
    expect(dossierTabs(false, 3).map(([, l]) => l)).toEqual(['Resumen', 'Impacto', 'Calles', 'Social · 3', 'Método', 'Informe'])
  })
})

describe('contenido de cada pestaña', () => {
  it('Resumen: decisión primero, luego qué se evaluó', async () => {
    const el = await mount()
    expect(titles(el)).toEqual(['Decisión', 'Qué se evaluó'])
    expect(el.textContent).toContain('Sin cambio relevante')
    expect(el.textContent).toContain('Afecta una sola calle')
    expect(el.querySelectorAll('.dz-chart').length).toBe(0)
  })
  it('un resultado sin conclusión clara se marca como no concluyente', async () => {
    const el = await mount({ conflict: true })
    expect(el.querySelector('.dz-verdict')?.textContent).toBe('No concluyente')
  })
  it('Impacto: indicadores y estado de la red, con los tramos en Alto o Crítico de las dos corridas', async () => {
    const el = await mount({ tab: 'impacto' })
    expect(titles(el)).toEqual(['Impacto medido en la zona', 'Estado de la red'])
    expect(el.querySelector('.dz-takeaway')?.textContent).toContain('1 → 2')
  })
  it('cada gráfico tiene su tabla equivalente y la fuente a la vista', async () => {
    for (const tab of ['impacto', 'viajes', 'calles']) {
      const el = await mount({ tab })
      const charts = [...el.querySelectorAll('.dz-chart')]
      expect(charts.length).toBeGreaterThan(0)
      for (const c of charts) {
        expect(c.querySelector('.dz-src')?.textContent).toContain('Fuente:')
        await act(async () => { (c.querySelector('.dz-src button') as HTMLButtonElement).click() })
        expect(c.querySelector('table')).not.toBeNull()
      }
    }
  })
  it('Viajes sin análisis del backend no inventa nada', async () => {
    const el = await mount({ tab: 'viajes', result: { ...result, comparison: { ...(comparison as object), trip_analysis: null } } })
    expect(el.querySelectorAll('.dz-sec').length).toBe(0)
  })
  it('Calles: el gráfico antes → después lista las calles que cambian', async () => {
    const el = await mount({ tab: 'calles' })
    expect(titles(el)).toEqual(['Calles que cambian'])
    expect(el.querySelectorAll('.dz-drow').length).toBe(2)
  })
  it('Método: trazabilidad de las dos corridas y avisos sin plegar', async () => {
    const el = await mount({ tab: 'metodo' })
    expect(getRun).toHaveBeenCalledWith('run_aaaaaaaa1111')
    expect(getRun).toHaveBeenCalledWith('run_bbbbbbbb2222')
    expect(el.querySelector('.dz-facts code')?.textContent).toBe('aaaaaaaa')
    expect(el.textContent).toContain('duró 1,1 min')
    expect(el.textContent).toContain('Aviso uno')
  })
  it('Informe: es el documento completo, con todas las secciones numeradas en orden', async () => {
    const el = await mount({ tab: 'informe' })
    expect(titles(el)).toEqual(['1Decisión', '2Qué se evaluó', '3Impacto medido en la zona', '4Estado de la red', '5Viaje a viaje', '6Calles que cambian', '7Social afectado', '8Método, límites y trazabilidad'])
    expect(el.textContent).toContain('Afecta una sola calle')
    expect(el.textContent).toContain('Aviso uno')
    expect(el.querySelector('.dz-chips')).toBeNull()
  })
  it('Informe: sin análisis viaje a viaje no inventa esa sección', async () => {
    const el = await mount({ tab: 'informe', result: { ...result, comparison: { ...(comparison as object), trip_analysis: null } } })
    expect(titles(el).join()).not.toContain('Viaje a viaje')
    expect(titles(el)[4]).toBe('5Calles que cambian')
  })
  it('Informe: la descarga son acciones de la cabecera y pide PDF y versión web por escenario', async () => {
    const el = await mount({ tab: 'informe' })
    expect(el.querySelector('.dz-reportbar')).not.toBeNull()
    const buttons = [...el.querySelectorAll('.dz-reportbar .report-actions button')]
    expect(buttons.map((b) => b.textContent)).toEqual(['Descargar PDF', 'Abrir versión web'])
    await act(async () => { (buttons[0] as HTMLButtonElement).click() })
    expect(deliverReport).toHaveBeenCalledWith('scn-12345678', 'pdf')
    await act(async () => { (buttons[1] as HTMLButtonElement).click() })
    expect(deliverReport).toHaveBeenCalledWith('scn-12345678', 'html')
  })
})
