import { groups } from '../map/context'
import { Icon } from './Icon'

export type LegendItem = { label: string; color: string }

/** Leyenda de lo que está aplicado en el mapa: la capa de las calles (con su escala) y las capas de entorno activas, que se quitan desde aquí. */
export function Legend({ controls, title, subtitle, items, scale, note, context, onRemove }: {
  controls?: React.ReactNode; title: string; subtitle?: string; items: LegendItem[]; scale?: boolean; note?: string; context: string[]; onRemove: (id: string) => void
}) {
  return <aside className="maplegend" aria-label="Vista y leyenda del mapa">
    {controls && <div className="lg-bar">{controls}</div>}
    <div className="lg-main">
      <p className="lg-title">{title}{subtitle && <small>{subtitle}</small>}</p>
      {note ? <p className="lg-note">{note}</p> : scale
        ? <div className="lg-scale"><div className="bar">{items.map((i) => <i key={i.label} style={{ background: i.color }} />)}</div><div className="names">{items.map((i) => <span key={i.label}>{i.label}</span>)}</div></div>
        : <ul className="lg-chips">{items.map((i) => <li key={i.label}><i style={{ background: i.color }} />{i.label}</li>)}</ul>}
    </div>
    {context.length > 0 && <div className="lg-ctx">
      <p className="lg-title">Entorno</p>
      <ul className="lg-chips">{context.map((id) => { const g = groups.find((x) => x.id === id)!; return <li key={id} className="on"><i style={{ background: g.color }} />{g.short}
        <button type="button" aria-label={`Quitar ${g.short}`} onClick={() => onRemove(id)}><Icon name="close" size={11} /></button></li> })}</ul>
    </div>}
  </aside>
}
