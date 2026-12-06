// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Assistant, type AssistantState } from '../components/Assistant'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

const answer: AssistantState = { loading: false, answer: { answer: 'No conviene.', source: 'llm', cached: false, affected_edges: ['a', 'b', 'c'], recommendation: { text: 'Mejor más verde.', scenario_id: 's2' } } as never }
const names: Record<string, string> = { a: 'Los Leones', b: 'Los Leones', c: 'Suecia' }

async function draw(state: AssistantState | null, minimized: boolean, extra: Partial<Parameters<typeof Assistant>[0]> = {}) {
  const el = document.createElement('div'); document.body.append(el)
  const props = { onMinimize: vi.fn(), onOpen: vi.fn(), onClose: vi.fn(), onTry: vi.fn(), onPickEdge: vi.fn(), canTry: () => true, nameOf: (id: string) => names[id], ...extra }
  await act(async () => { createRoot(el).render(<Assistant state={state} minimized={minimized} {...props} />) })
  return { el, props }
}

describe('tarjeta del asistente', () => {
  it('abierta muestra resumen, recomendación y cuántas calles marca (sin repetir nombres)', async () => {
    const { el } = await draw(answer, false)
    expect(el.textContent).toContain('No conviene.')
    expect(el.textContent).toContain('2 calles marcadas en el mapa')
    expect(el.textContent).toContain('Probar esa alternativa')
  })
  it('Esc la minimiza', async () => {
    const { props } = await draw(answer, false)
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(props.onMinimize).toHaveBeenCalledTimes(1)
  })
  it('mientras carga no se puede minimizar', async () => {
    const { el, props } = await draw({ loading: true }, false)
    expect(el.querySelector('[aria-label^="Minimizar"]')).toBeNull()
    await act(async () => { window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' })) })
    expect(props.onMinimize).not.toHaveBeenCalled()
  })
  it('minimizada es una píldora que la reabre', async () => {
    const { el, props } = await draw(answer, true)
    expect(el.querySelector('.answer')).toBeNull()
    await act(async () => { (el.querySelector('.assistant-pill') as HTMLButtonElement).click() })
    expect(props.onOpen).toHaveBeenCalled()
  })
})
