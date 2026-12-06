/* Familia de desplegables reutilizables. Todo menú de la interfaz sale de aquí:
   Dropdown (el globo base), Select (elegir una opción), Checklist (marcar varias) y Collapse (sección que se abre y cierra). */
import { useEffect, useId, useRef, useState, type ReactNode } from 'react'
import { Icon } from './Icon'

type Align = 'start' | 'end'
type Side = 'down' | 'up'

/** Globo base: botón + panel flotante. Se cierra al hacer clic fuera o con Esc (y devuelve el foco al botón). */
export function Dropdown({ trigger, label, align = 'start', side = 'down', variant = 'solid', disabled, className = '', width, children }: {
  trigger: ReactNode; label?: string; align?: Align; side?: Side; variant?: 'solid' | 'bare'; disabled?: boolean; className?: string; width?: number
  children: ReactNode | ((close: () => void) => ReactNode)
}) {
  const [open, setOpen] = useState(false)
  const root = useRef<HTMLDivElement>(null)
  const id = useId()
  const close = () => setOpen(false)
  useEffect(() => {
    if (!open) return
    const out = (e: PointerEvent) => { if (!root.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') { setOpen(false); root.current?.querySelector<HTMLButtonElement>('.dd-trigger')?.focus() } }
    document.addEventListener('pointerdown', out); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', out); document.removeEventListener('keydown', esc) }
  }, [open])
  return <div ref={root} className={`dd ${variant} ${className}`.trim()} data-open={open || undefined}>
    <button type="button" className="dd-trigger" aria-haspopup="dialog" aria-expanded={open} aria-controls={id} aria-label={label} disabled={disabled} onClick={() => setOpen(!open)}>{trigger}</button>
    {open && <div id={id} className={`dd-panel ${align} ${side}`} role="dialog" aria-label={label} style={width ? { width } : undefined}>{typeof children === 'function' ? children(close) : children}</div>}
  </div>
}

export type Option<T extends string> = { value: T; label: string; hint?: string }

/** Elegir una opción de una lista. Reemplaza al <select> nativo; se maneja con flechas, Enter y Esc. */
export function Select<T extends string>({ value, options, onChange, label, icon, disabled, variant = 'solid', align = 'start', className }: {
  value: T; options: Option<T>[]; onChange: (v: T) => void; label: string; icon?: Parameters<typeof Icon>[0]['name']; disabled?: boolean; variant?: 'solid' | 'bare'; align?: Align; className?: string
}) {
  const current = options.find((o) => o.value === value)
  const move = (e: React.KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return
    e.preventDefault()
    const items = [...e.currentTarget.querySelectorAll<HTMLButtonElement>('[role=option]')]
    const at = items.indexOf(document.activeElement as HTMLButtonElement)
    items[(at + (e.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length]?.focus()
  }
  return <Dropdown label={label} variant={variant} align={align} disabled={disabled} className={`select ${className ?? ''}`} trigger={<>{icon && <Icon name={icon} size={15} />}<span>{current?.label ?? '—'}</span><Icon name="chevron" size={13} /></>}>
    {(close) => <div role="listbox" aria-label={label} onKeyDown={move}>
      {options.map((o) => <button key={o.value} type="button" role="option" aria-selected={o.value === value} ref={(el) => { if (el && o.value === value) queueMicrotask(() => el.focus()) }} onClick={() => { onChange(o.value); close() }}>
        <span>{o.label}{o.hint && <small>{o.hint}</small>}</span>{o.value === value && <Icon name="check" size={14} />}
      </button>)}
    </div>}
  </Dropdown>
}

export type Check = { id: string; label: string; hint?: string; color?: string }

/** Lista de interruptores (varias opciones activas a la vez). Se usa sola dentro de otro panel o dentro de `Checklist`. */
export function CheckGroup({ title, subtitle, items, active, onChange, note, layout = 'list' }: { title: string; subtitle?: string; items: Check[]; active: string[]; onChange: (next: string[]) => void; note?: string; layout?: 'list' | 'tiles' }) {
  const toggle = (id: string) => onChange(active.includes(id) ? active.filter((a) => a !== id) : [...active, id])
  return <section className={`cg${layout === 'tiles' ? ' tiles' : ''}`}>
    <div className="dd-head">
      <span><h3>{title}</h3>{subtitle && <small>{subtitle}</small>}</span>
      {active.length > 0 && <button type="button" className="dd-clear" onClick={() => onChange([])}>Quitar todas</button>}
    </div>
    {items.map((it) => <label key={it.id} className="ck" title={it.hint} data-on={active.includes(it.id) || undefined} style={it.color ? { ['--c' as string]: it.color } : undefined}>
      <input type="checkbox" checked={active.includes(it.id)} onChange={() => toggle(it.id)} />
      <i className="ck-dot" aria-hidden />
      <span className="ck-text"><b>{it.label}</b>{it.hint && <small>{it.hint}</small>}</span>
      <i className="ck-switch" aria-hidden />
    </label>)}
    {note && <p className="dd-note"><Icon name="pin" size={12} />{note}</p>}
  </section>
}

/** Activar varias opciones (p. ej. capas del entorno), como interruptores. El botón muestra cuántas hay activas. */
export function Checklist({ title, subtitle, items, active, onChange, icon, label, note, align = 'end', side = 'down', className }: {
  title: string; subtitle?: string; items: Check[]; active: string[]; onChange: (next: string[]) => void; icon?: Parameters<typeof Icon>[0]['name']; label: string; note?: string; align?: Align; side?: Side; className?: string
}) {
  return <Dropdown label={label} align={align} side={side} width={348} className={`checklist ${className ?? ''}`} trigger={<>{icon && <Icon name={icon} size={15} />}{label}{active.length > 0 && <b>{active.length}</b>}<Icon name="chevron" size={13} /></>}>
    <CheckGroup title={title} subtitle={subtitle} items={items} active={active} onChange={onChange} note={note} />
  </Dropdown>
}

export type Choice<T extends string> = { value: T; label: string; hint?: string; color?: string }

/** Elegir exactamente una opción, como tarjetas con descripción (radio). */
export function ChoiceGroup<T extends string>({ title, subtitle, value, options, onChange, disabled, note, layout = 'list' }: { title: string; subtitle?: string; value: T; options: Choice<T>[]; onChange: (v: T) => void; disabled?: boolean; note?: string; layout?: 'list' | 'tiles' }) {
  return <section className={`cg${layout === 'tiles' ? ' tiles' : ''}`} role="radiogroup" aria-label={title}>
    <div className="dd-head"><span><h3>{title}</h3>{subtitle && <small>{subtitle}</small>}</span></div>
    {options.map((o) => <button key={o.value} type="button" role="radio" aria-checked={o.value === value} disabled={disabled} className="ck choice" title={o.hint} data-on={o.value === value || undefined} style={o.color ? { ['--c' as string]: o.color } : undefined} onClick={() => onChange(o.value)}>
      <i className="ck-dot" aria-hidden />
      <span className="ck-text"><b>{o.label}</b>{o.hint && <small>{o.hint}</small>}</span>
      <i className="ck-radio" aria-hidden />
    </button>)}
    {layout === 'tiles' && !note && options.find((o) => o.value === value)?.hint && <p className="cg-hint">{options.find((o) => o.value === value)!.hint}</p>}
    {note && <p className="dd-note">{note}</p>}
  </section>
}

/** Sección que se abre y cierra (resumen + contenido). Mantiene <details> por accesibilidad y teclado nativos. */
export function Collapse({ title, open, className = '', children }: { title: ReactNode; open?: boolean; className?: string; children: ReactNode }) {
  return <details className={`collapse ${className}`.trim()} open={open}>
    <summary><span>{title}</span><Icon name="chevron" size={13} /></summary>
    {children}
  </details>
}
