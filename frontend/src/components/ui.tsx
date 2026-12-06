import { useId } from 'react'
import { motion } from 'motion/react'
import type { Comparison, Schedule } from '../api'

export function Segmented<T extends string>({ value, options, onChange, disabled }: { value: T; options: [T, string][]; onChange: (v: T) => void; disabled?: boolean }) {
  const id = useId()
  return <div className="segmented">{options.map(([v, l]) => <button key={v} disabled={disabled} aria-pressed={v === value} onClick={() => onChange(v)}>
    {v === value && <motion.i layoutId={id} className="glide" transition={{ type: 'spring', stiffness: 420, damping: 32 }} />}<span>{l}</span>
  </button>)}</div>
}
export const schedules: [Schedule, string][] = [['morning_peak', 'Punta mañana'], ['off_peak', 'Punta mediodía'], ['evening_peak', 'Punta tarde']]
const n = (v: number) => v.toLocaleString('es-CL')
const signed = (v: number) => `${v > 0 ? '+' : ''}${n(v)}`

export function Results({ metrics }: { metrics: Comparison['metrics'] }) {
  const changed = metrics.filter((m) => m.delta !== 0)
  return <>
    <h2>Indicadores de la zona</h2>
    <p className="muted">Mejoran: {changed.filter((m) => m.improved).length} · Empeoran: {changed.filter((m) => !m.improved).length} · Sin cambio: {metrics.length - changed.length}</p>
    <div className="kpis">{metrics.slice(0, 3).map((m) => <div key={m.key}>
      <strong className={m.delta === 0 ? '' : m.improved ? 'good' : 'bad'}>{m.delta_pct == null ? '—' : `${signed(m.delta_pct)}%`}</strong>
      <span>{m.label}</span>
    </div>)}</div>
    <table>
      <thead><tr><th>Indicador</th><th>Base</th><th>Prop.</th><th>Δ %</th></tr></thead>
      <tbody>{metrics.map((m) => <tr key={m.key}>
        <th scope="row">{m.label}<small>{m.unit} · mejor si {m.better === 'lower' ? 'baja' : 'sube'}</small></th>
        <td>{n(m.baseline)}</td><td><b>{n(m.proposed)}</b></td>
        <td className={m.delta === 0 ? '' : m.improved ? 'good' : 'bad'}>{m.delta_pct == null ? '—' : signed(m.delta_pct)}</td>
      </tr>)}</tbody>
    </table>
  </>
}

/** Calles cuya congestión cambia, según la comparación del backend. */
export function Impacts({ impacts, onSelect }: { impacts: Comparison['edge_impacts']; onSelect: (id: string) => void }) {
  if (!impacts.length) return <p className="muted">Ninguna calle cambia de forma significativa.</p>
  return <>{impacts.slice(0, 8).map((e) => <button key={e.edge_id} className="street" onClick={() => onSelect(e.edge_id)}>
    <span>{e.name ?? e.edge_id}<small>{n(e.baseline_speed_kmh)} → {n(e.proposed_speed_kmh)} km/h{e.is_intervened ? ' · intervenida' : ''}</small></span>
    <em className={e.effect === 'improved' ? 'good' : 'bad'}>{signed(Math.round(e.delta_congestion * 100))} pts</em>
  </button>)}</>
}
