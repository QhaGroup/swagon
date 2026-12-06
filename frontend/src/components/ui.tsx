import { useId } from 'react'
import { motion } from 'motion/react'
import type { Comparison, EdgeMetrics, MapResponse, Schedule } from '../api'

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

type TableProps = { data: MapResponse; baseline: EdgeMetrics[]; proposed: EdgeMetrics[]; onSelect: (id: string) => void }

export function EdgeTable({ data, baseline, proposed, onSelect }: TableProps) {
  const name = (id: string) => data.features.find((f) => f.properties.id === id)?.properties.name ?? id
  return <>
    <h2>Detalle por arco</h2>
    <table>
      <thead><tr><th>Arco</th><th>Vel. media<small>km/h</small></th><th>Espera<small>s</small></th><th>Congestión<small>%</small></th></tr></thead>
      <tbody>{[...proposed].sort((a, b) => b.congestion - a.congestion).map((p) => {
        const b = baseline.find((e) => e.edge_id === p.edge_id)
        const cell = (before: number | undefined, after: number, higherIsBetter: boolean) => (
          <td><b className={before === undefined || before === after ? '' : after > before === higherIsBetter ? 'good' : 'bad'}>{n(after)}</b>{before !== undefined && <small>base {n(before)}</small>}</td>
        )
        const pc = (v: number) => Math.round(v * 100)
        return <tr key={p.edge_id}>
          <th scope="row"><button className="link" onClick={() => onSelect(p.edge_id)}>{name(p.edge_id)}</button></th>
          {cell(b?.mean_speed_kmh, p.mean_speed_kmh, true)}
          {cell(b?.waiting_time_s, p.waiting_time_s, false)}
          {cell(b && pc(b.congestion), pc(p.congestion), false)}
        </tr>
      })}</tbody>
    </table>
  </>
}
