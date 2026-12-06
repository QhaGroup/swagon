// @vitest-environment happy-dom
import { beforeEach, describe, expect, it } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { usePersisted } from '../usePersisted'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

function Probe({ k }: { k: string }) {
  const [open, set] = usePersisted(k, true)
  return <button onClick={() => set(!open)}>{open ? 'abierto' : 'plegado'}</button>
}
async function draw(k: string) {
  const el = document.createElement('div'); document.body.append(el)
  await act(async () => { createRoot(el).render(<Probe k={k} />) })
  return el
}

describe('preferencia que se recuerda', () => {
  beforeEach(() => localStorage.clear())
  it('parte con el valor inicial, cambia y lo guarda', async () => {
    const el = await draw('t1')
    expect(el.textContent).toBe('abierto')
    await act(async () => { el.querySelector('button')!.click() })
    expect(el.textContent).toBe('plegado'); expect(localStorage.getItem('t1')).toBe('0')
  })
  it('al volver a abrir la app recuerda lo último', async () => {
    localStorage.setItem('t2', '0')
    expect((await draw('t2')).textContent).toBe('plegado')
  })
})
