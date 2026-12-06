// @vitest-environment happy-dom
import { describe, expect, it } from 'vitest'
import { act, type ComponentType } from 'react'
import { createRoot } from 'react-dom/client'
import { Steps } from '../components/Steps'
import { Report as ReportRaw } from '../components/Report'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
const Report = ReportRaw as unknown as ComponentType<Record<string, unknown>>

function mount(node: React.ReactElement) {
  const el = document.createElement('div')
  document.body.appendChild(el)
  act(() => { createRoot(el).render(node) })
  return el
}

describe('recorrido de la demo', () => {
  it('marca los pasos hechos y el actual', () => {
    const el = mount(<Steps at={2} />)
    const items = [...el.querySelectorAll('li')]
    expect(items.map((i) => i.className)).toEqual(['done', 'done', 'now', ''])
    expect(items[2].getAttribute('aria-current')).toBe('step')
  })
})

describe('informe con resultado dentro del ruido', () => {
  const comparison = { impact_score: { score: 61, risk: 'low', complexity: 'low' }, metrics: [], edge_impacts: [], method: null }
  const base = { zone: 'Z', period: 'Punta', title: 'T', conclusion: 'c', comparison, note: '', onClose: () => {} }
  it('avisa que no se distingue del ruido', () => {
    expect(mount(<Report {...base} noisy />).textContent).toContain('Sin diferencia distinguible del ruido')
  })
  it('sin ruido no muestra el aviso', () => {
    expect(mount(<Report {...base} />).textContent).not.toContain('Sin diferencia distinguible del ruido')
  })
})
