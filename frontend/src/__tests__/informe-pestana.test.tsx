// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'

const deliverReport = vi.fn(async () => null)
vi.mock('../report', () => ({ deliverReport: (...a: unknown[]) => (deliverReport as (...x: unknown[]) => unknown)(...a) }))
vi.mock('../api', () => ({ isMock: false }))
const { ReportTab } = await import('../components/ReportTab')

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const metric = (key: string, label: string, baseline: number, proposed: number, improved: boolean) =>
  ({ key, label, unit: 's', baseline, proposed, delta: proposed - baseline, delta_pct: Math.round(((proposed - baseline) / baseline) * 1000) / 10, improved })
const impact = (id: string, name: string, effect: string, d: number) =>
  ({ edge_id: id, name, effect, delta_congestion: d, baseline_speed_kmh: 30, proposed_speed_kmh: 25, baseline_congestion: 0.4, proposed_congestion: 0.4 + d, delta_speed_kmh: -5, is_intervened: id === 'a' })
const comparison = {
  metrics: [metric('avg_travel_time', 'Tiempo de viaje promedio', 150, 153, false)],
  edge_impacts: [impact('a', 'Andrés Bello', 'worsened', 0.12), impact('b', 'Los Leones', 'improved', -0.08)],
  impact_score: { score: 48, risk: 'low', complexity: 'medium', rationale: ['Afecta una sola calle'] },
  trip_analysis: { paired_trips: 100, lost_trips: 5, new_trips: 0, median_delta_s: 0, mean_delta_s: 2, median_delta_pct: 0, share_worse: 0.2, share_better: 0.1, groups: [], warnings: [] },
} as never
const props = { scenarioId: 'scn-1', zone: 'Zona', period: 'Punta', title: 'Prueba', measures: ['Pista bus en Andrés Bello'], verdict: 'Sin cambio relevante', tone: '' as const, conflict: false, conclusion: 'Conclusión', comparison, nearby: ['Clínica (a 40 m)'], assumptions: ['Supuesto uno'], demand: 'SECTRA', warnings: ['Aviso uno'], onPrint: vi.fn() }

describe('pestaña Informe', () => {
  it('ordena el documento: decisión primero, sustento después y la descarga al final', async () => {
    const el = document.createElement('div'); document.body.append(el)
    await act(async () => { createRoot(el).render(<ReportTab {...props} />) })
    const titles = [...el.querySelectorAll('.rp-sec h4')].map((h) => h.textContent)
    expect(titles).toEqual(['1Decisión', '2Qué se evaluó', '3Impacto medido en la zona', '4Viaje a viaje', '5Quién gana y quién pierde', '6Sustento técnico', '7Descargar'])
    expect(el.textContent).toContain('Sin cambio relevante')
    expect(el.textContent).toContain('Aviso uno')
    expect(el.textContent).toContain('Supuesto uno')
    expect(el.querySelectorAll('.rp-rows.streets li').length).toBe(2)
  })
  it('sin análisis viaje a viaje no inventa esa sección', async () => {
    const el = document.createElement('div'); document.body.append(el)
    await act(async () => { createRoot(el).render(<ReportTab {...props} comparison={{ ...(comparison as object), trip_analysis: null } as never} />) })
    expect([...el.querySelectorAll('.rp-sec h4')].map((h) => h.textContent)).not.toContain('4Viaje a viaje')
    expect([...el.querySelectorAll('.rp-sec h4')].at(-1)?.textContent).toBe('6Descargar')
  })
  it('un resultado sin conclusión clara se marca como no concluyente', async () => {
    const el = document.createElement('div'); document.body.append(el)
    await act(async () => { createRoot(el).render(<ReportTab {...props} conflict />) })
    expect(el.querySelector('.rp-verdict')?.textContent).toBe('No concluyente')
  })
  it('con backend real pide PDF y versión web por escenario', async () => {
    const el = document.createElement('div'); document.body.append(el)
    await act(async () => { createRoot(el).render(<ReportTab {...props} />) })
    const buttons = [...el.querySelectorAll('.report-actions button')]
    expect(buttons.map((b) => b.textContent)).toEqual(['Descargar PDF', 'Abrir versión web'])
    await act(async () => { (buttons[0] as HTMLButtonElement).click() })
    expect(deliverReport).toHaveBeenCalledWith('scn-1', 'pdf')
    await act(async () => { (buttons[1] as HTMLButtonElement).click() })
    expect(deliverReport).toHaveBeenCalledWith('scn-1', 'html')
  })
})
