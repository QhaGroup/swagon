// @vitest-environment happy-dom
import { describe, expect, it, vi } from 'vitest'
import { act } from 'react'
import { createRoot } from 'react-dom/client'
import { Checklist, Collapse, Select } from '../components/Dropdown'

;(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true

async function draw(node: React.ReactNode) {
  const el = document.createElement('div'); document.body.append(el)
  await act(async () => { createRoot(el).render(node) })
  return el
}
const click = (el: Element | null) => act(async () => { (el as HTMLElement).click() })
const press = (key: string) => act(async () => { document.dispatchEvent(new KeyboardEvent('keydown', { key, bubbles: true })) })

describe('Select', () => {
  const options = [{ value: 'a', label: 'Providencia' }, { value: 'b', label: 'Ñuñoa' }] as const
  it('muestra la opción actual, abre la lista y elige', async () => {
    const onChange = vi.fn()
    const el = await draw(<Select label="Zona" value="a" options={[...options]} onChange={onChange} />)
    expect(el.querySelector('.dd-trigger')!.textContent).toContain('Providencia')
    expect(el.querySelector('[role=listbox]')).toBeNull()
    await click(el.querySelector('.dd-trigger'))
    expect(el.querySelector('.dd-trigger')!.getAttribute('aria-expanded')).toBe('true')
    expect(el.querySelectorAll('[role=option]')).toHaveLength(2)
    await click(el.querySelectorAll('[role=option]')[1])
    expect(onChange).toHaveBeenCalledWith('b')
    expect(el.querySelector('[role=listbox]')).toBeNull()
  })
  it('se cierra con Esc y no abre si está deshabilitado', async () => {
    const el = await draw(<Select label="Zona" value="a" options={[...options]} onChange={() => {}} />)
    await click(el.querySelector('.dd-trigger')); await press('Escape')
    expect(el.querySelector('[role=listbox]')).toBeNull()
    const off = await draw(<Select label="Zona" value="a" disabled options={[...options]} onChange={() => {}} />)
    await click(off.querySelector('.dd-trigger'))
    expect(off.querySelector('[role=listbox]')).toBeNull()
  })
  it('se cierra al hacer clic fuera', async () => {
    const el = await draw(<Select label="Zona" value="a" options={[...options]} onChange={() => {}} />)
    await click(el.querySelector('.dd-trigger'))
    await act(async () => { document.body.dispatchEvent(new Event('pointerdown', { bubbles: true })) })
    expect(el.querySelector('[role=listbox]')).toBeNull()
  })
})

describe('Checklist', () => {
  const items = [{ id: 'x', label: 'Servicios', color: '#f00' }, { id: 'y', label: 'Metro' }]
  it('cuenta lo activo, marca y desmarca, y quita todo', async () => {
    const onChange = vi.fn()
    const el = await draw(<Checklist label="Entorno" title="Capas" items={items} active={['x']} onChange={onChange} />)
    expect(el.querySelector('.dd-trigger b')!.textContent).toBe('1')
    await click(el.querySelector('.dd-trigger'))
    await click(el.querySelectorAll('input')[1]); expect(onChange).toHaveBeenLastCalledWith(['x', 'y'])
    await click(el.querySelectorAll('input')[0]); expect(onChange).toHaveBeenLastCalledWith([])
    await click(el.querySelector('.dd-clear')); expect(onChange).toHaveBeenLastCalledWith([])
  })
})

describe('Collapse', () => {
  it('respeta open y muestra el título', async () => {
    const el = await draw(<><Collapse title="Uno" open><p>a</p></Collapse><Collapse title="Dos"><p>b</p></Collapse></>)
    const [one, two] = [...el.querySelectorAll('details')]
    expect(one.open).toBe(true); expect(two.open).toBe(false)
    expect(two.querySelector('summary')!.textContent).toContain('Dos')
  })
})
