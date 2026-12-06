import { useId } from 'react'
import { motion } from 'motion/react'
import type { Comparison, Schedule } from '../api'
import { CountUp } from './CountUp'
import { display, num } from '../format'
import { ciText, isNoise, methodText, NOISE, toneOf } from '../significance'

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
  // Lo que el backend marca como ruido (contrato 0.6.0) no cuenta como mejora ni como empeora.
  const noise = metrics.filter((m) => isNoise(m.significant))
  const changed = metrics.filter((m) => m.delta !== 0 && !isNoise(m.significant))
  return <>
    <h2>Indicadores de la zona</h2>
    <p className="muted">Mejoran: {changed.filter((m) => m.improved).length} · Empeoran: {changed.filter((m) => !m.improved).length} · Sin cambio: {metrics.length - changed.length - noise.length}{noise.length > 0 && ` · Dentro del ruido: ${noise.length}`}</p>
    <div className="kpis">{metrics.slice(0, 3).map((m) => <div key={m.key}>
      <strong className={toneOf(m)}>{m.delta_pct == null ? '—' : `${signed(m.delta_pct)}%`}</strong>
      <span>{m.label}{isNoise(m.significant) && <small className="noise">{NOISE}</small>}</span>
    </div>)}</div>
    <table>
      <thead><tr><th>Indicador</th><th>Base</th><th>Prop.</th><th>Δ %</th></tr></thead>
      <tbody>{metrics.map((m) => <tr key={m.key}>
        <th scope="row">{m.label}<small>{display(m.baseline, m.unit).unit} · mejor si {m.better === 'lower' ? 'baja' : 'sube'}</small></th>
        <td>{num(display(m.baseline, m.unit).value)}</td><td><b>{num(display(m.proposed, m.unit).value)}</b></td>
        <td className={toneOf(m)} title={ciText(m.ci95_low, m.ci95_high, m.unit) ?? undefined}>{m.delta_pct == null ? '—' : signed(m.delta_pct)}{isNoise(m.significant) && <small>ruido</small>}</td>
      </tr>)}</tbody>
    </table>
  </>
}

/** Cómo se obtuvieron las cifras (contrato 0.6.0). Nada si el run es antiguo. */
export function Method({ method }: { method: Comparison['method'] }) {
  const text = methodText(method)
  return text ? <p className="muted method">{text}</p> : null
}

/** Calles cuya congestión cambia, según la comparación del backend. */
export function Impacts({ impacts, onSelect, limit = 8 }: { impacts: Comparison['edge_impacts']; onSelect: (id: string) => void; limit?: number }) {
  if (!impacts.length) return <p className="muted">Ninguna calle cambia de forma significativa.</p>
  return <>{impacts.slice(0, limit).map((e) => <button key={e.edge_id} className="street" onClick={() => onSelect(e.edge_id)}>
    <span>{e.name ?? e.edge_id}<small>{n(e.baseline_speed_kmh)} → {n(e.proposed_speed_kmh)} km/h{e.is_intervened ? ' · intervenida' : ''}</small></span>
    <em className={e.effect === 'improved' ? 'good' : 'bad'}>{signed(Math.round(e.delta_congestion * 100))} pts</em>
  </button>)}</>
}

type Alternative = { id: string; title: string; comparison: Comparison }

/** Alternativas lado a lado. "Mejor" solo si una supera a las demás y mejora la situación actual. */
export function Compare({ items, shown, onPick }: { items: Alternative[]; shown: string; onPick: (id: string) => void }) {
  const score = (a: Alternative) => a.comparison.impact_score.score
  const top = Math.max(...items.map(score))
  const best = top > 50 && items.filter((a) => score(a) === top).length === 1 ? items.find((a) => score(a) === top) : undefined
  const risk = { low: 'bajo', medium: 'medio', high: 'alto' }
  return <div className="compare" style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
    {[...items].reverse().map((a, i) => {
      const { stars, score: value, risk: level } = a.comparison.impact_score
      const tm = a.comparison.metrics.find((m) => m.key === 'avg_travel_time'), travel = tm?.delta_pct
      return <button key={a.id} className={a === best ? 'best' : ''} aria-pressed={a.id === shown} title={a.title} onClick={() => onPick(a.id)}>
        <b>{String.fromCharCode(65 + i)}{a === best && <em>Mejor</em>}</b>
        <strong className={value > 52 ? 'good' : value < 48 ? 'bad' : ''}><CountUp value={value} /></strong>
        <span className="stars" aria-label={`${stars} de 5 estrellas`}>{'★'.repeat(stars)}<i>{'★'.repeat(5 - stars)}</i></span>
        <small>Viaje {travel == null ? '—' : isNoise(tm?.significant) ? '≈ ruido' : `${signed(travel)}%`}</small>
        <small>Riesgo {risk[level]}</small>
        <span className="what">{a.title}</span>
      </button>
    })}
  </div>
}
