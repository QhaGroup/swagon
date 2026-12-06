// @vitest-environment happy-dom
import { describe, expect, it, beforeEach, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { DrawerGrip } from '../components/DrawerGrip'
import { usePersistedNumber } from '../usePersisted'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true
beforeEach(() => localStorage.clear())

function Probe({ k }: { k: string }) {
  const [v, set] = usePersistedNumber(k)
  return <button onClick={() => set(v === null ? 512.4 : null)}>{v === null ? 'sin preferencia' : `ancho ${v}`}</button>
}

describe('ancho del panel recordado', () => {
  it('guarda el ancho elegido (redondeado) y lo recupera; null lo borra', async () => {
    const el = document.createElement('div'); document.body.append(el)
    await act(async () => { createRoot(el).render(<Probe k="swagon.test" />) })
    const b = el.querySelector('button') as HTMLButtonElement
    expect(b.textContent).toBe('sin preferencia')
    await act(async () => { b.click() })
    expect(localStorage.getItem('swagon.test')).toBe('512')
    await act(async () => { b.click() })
    expect(localStorage.getItem('swagon.test')).toBeNull()
  })
  it('ignora valores guardados que no son un ancho válido', async () => {
    localStorage.setItem('swagon.test', 'abc')
    const el = document.createElement('div'); document.body.append(el)
    await act(async () => { createRoot(el).render(<Probe k="swagon.test" />) })
    expect(el.textContent).toBe('sin preferencia')
  })
})

describe('asa del panel', () => {
  const mount = async (width = 440) => {
    const onChange = vi.fn(), onReset = vi.fn()
    const el = document.createElement('div'); document.body.append(el)
    await act(async () => { createRoot(el).render(<DrawerGrip width={width} onChange={onChange} onReset={onReset} min={320} max={() => 700} />) })
    return { grip: el.querySelector('[role=separator]') as HTMLElement, onChange, onReset }
  }
  const key = (grip: HTMLElement, k: string, shiftKey = false) => act(async () => { grip.dispatchEvent(new KeyboardEvent('keydown', { key: k, shiftKey, bubbles: true })) })
  it('se puede ajustar con el teclado: izquierda ensancha y derecha angosta', async () => {
    const { grip, onChange } = await mount(440)
    await key(grip, 'ArrowLeft'); expect(onChange).toHaveBeenLastCalledWith(464)
    await key(grip, 'ArrowRight'); expect(onChange).toHaveBeenLastCalledWith(416)
    await key(grip, 'ArrowLeft', true); expect(onChange).toHaveBeenLastCalledWith(520)
  })
  it('nunca pasa de los límites', async () => {
    const wide = await mount(690)
    await key(wide.grip, 'ArrowLeft', true); expect(wide.onChange).toHaveBeenLastCalledWith(700)
    const narrow = await mount(330)
    await key(narrow.grip, 'ArrowRight', true); expect(narrow.onChange).toHaveBeenLastCalledWith(320)
  })
  it('doble clic y Inicio vuelven al tamaño original, y expone su valor para lectores de pantalla', async () => {
    const { grip, onReset } = await mount()
    expect(grip.getAttribute('aria-valuenow')).toBe('440')
    await act(async () => { grip.dispatchEvent(new MouseEvent('dblclick', { bubbles: true })) })
    await key(grip, 'Home')
    expect(onReset).toHaveBeenCalledTimes(2)
  })
})
