import { useEffect, useRef } from 'react'
import { groups, type ContextId } from '../map/context'
import { Icon } from './Icon'

/** Capas de contexto con datos de OpenStreetMap: selector en la esquina del mapa, se abre hacia arriba. */
export function Surroundings({ active, onChange, shifted }: { active: string[]; onChange: (next: string[]) => void; shifted?: boolean }) {
  const box = useRef<HTMLDetailsElement>(null)
  // Se cierra al hacer clic fuera o con Esc, para no dejar el menú tapando el mapa.
  useEffect(() => {
    const close = () => box.current?.removeAttribute('open')
    const out = (e: PointerEvent) => { if (box.current?.open && !box.current.contains(e.target as Node)) close() }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') close() }
    document.addEventListener('pointerdown', out); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', out); document.removeEventListener('keydown', esc) }
  }, [])
  const toggle = (id: ContextId) => onChange(active.includes(id) ? active.filter((a) => a !== id) : [...active, id])
  return <details ref={box} className={`ctx${shifted ? ' shifted' : ''}`}>
    <summary><Icon name="pin" size={15} />Entorno{active.length > 0 && <b>{active.length}</b>}</summary>
    <div className="menu" role="group" aria-label="Capas de entorno">
      <h3>Capas de entorno</h3>
      {groups.map((g) => <label key={g.id}>
        <input type="checkbox" checked={active.includes(g.id)} onChange={() => toggle(g.id)} />
        <i style={{ background: g.color }} />
        <span>{g.label}</span>
      </label>)}
      <small>Fuente: OpenStreetMap. Puede estar incompleto: si algo no aparece, no significa que no exista.</small>
    </div>
  </details>
}
