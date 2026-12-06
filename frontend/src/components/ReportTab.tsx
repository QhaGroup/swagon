import type { Affected } from '../map/social'
import { useState } from 'react'
import { isMock, type Comparison, type ReportFormat } from '../api'
import { deliverReport } from '../report'
import { display, num } from '../format'
import { Results } from './ui'
import { Collapse } from './Dropdown'

const levels = { low: 'bajo', medium: 'medio', high: 'alto' }
const pct = (v: number) => `${Math.round(v * 100)} %`
const sgn = (v: number, d = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${num(Math.abs(v), d)}`

type Props = {
  scenarioId: string; zone: string; period: string; title: string
  measures: string[]; verdict: string; tone: '' | 'up' | 'down'; conflict: boolean; conclusion: string
  comparison: Comparison; nearby: string[]; social?: Affected[]; assumptions: string[]; demand: string; warnings: string[]
  onPrint: () => void
}

const Sec = ({ n, title, children }: { n: number; title: string; children: React.ReactNode }) =>
  <section className="rp-sec"><h4><i>{n}</i>{title}</h4>{children}</section>

/** Barra que sale del centro: hacia la derecha sube, hacia la izquierda baja; el color dice si es bueno o malo. */
const Diverge = ({ value, max, good }: { value: number; max: number; good: boolean }) => {
  const w = Math.min(50, (Math.abs(value) / max) * 50)
  return <span className="rp-div" aria-hidden><i className={good ? 'good' : 'bad'} style={value >= 0 ? { left: '50%', width: `${w}%` } : { right: '50%', width: `${w}%` }} /></span>
}

/** Informe dentro del drawer: la decisión primero, luego la evidencia y el sustento técnico; la descarga, al final. */
export function ReportTab({ scenarioId, zone, period, title, measures, verdict, tone, conflict, conclusion, comparison, nearby, social = [], assumptions, demand, warnings, onPrint }: Props) {
  const [busy, setBusy] = useState<ReportFormat | null>(null)
  const [note, setNote] = useState('')
  const s = comparison.impact_score
  const trip = comparison.trip_analysis ?? null
  const metrics = comparison.metrics.filter((m) => m.delta_pct != null)
  const maxPct = Math.max(5, ...metrics.map((m) => Math.abs(m.delta_pct!)))
  const worse = comparison.edge_impacts.filter((e) => e.effect === 'worsened').sort((a, b) => b.delta_congestion - a.delta_congestion).slice(0, 4)
  const better = comparison.edge_impacts.filter((e) => e.effect === 'improved').sort((a, b) => a.delta_congestion - b.delta_congestion).slice(0, 3)
  const maxPts = Math.max(0.05, ...[...worse, ...better].map((e) => Math.abs(e.delta_congestion)))
  const same = trip ? Math.max(0, 1 - trip.share_worse - trip.share_better) : 0
  const flags = conflict ? 'No concluyente' : verdict

  async function get(format: ReportFormat) {
    setBusy(format); setNote('')
    try { setNote((await deliverReport(scenarioId, format)) ?? '') }
    catch (e) { setNote(e instanceof Error ? e.message : 'No se pudo generar el informe.') }
    finally { setBusy(null) }
  }

  return <article className="report-tab" aria-label="Informe">
    <div className="rp-head"><small>{zone} · {period}</small><h3>{title}</h3></div>

    <Sec n={1} title="Decisión">
      <p className={`rp-verdict ${conflict ? 'mixed' : tone}`}>{flags}</p>
      <p className="rp-lead">{conclusion}</p>
      <div className="rp-scale" role="img" aria-label={`Puntaje ${s.score} de 100; 50 es neutro`}>
        <i className="neutral" /><b style={{ left: `${Math.max(0, Math.min(100, s.score))}%` }}>{s.score}</b>
      </div>
      <div className="rp-ticks"><span>0 · empeora</span><span>50 · neutro</span><span>100 · mejora</span></div>
      <p className="rp-fine">Riesgo {levels[s.risk]} · complejidad {levels[s.complexity]}</p>
    </Sec>

    <Sec n={2} title="Qué se evaluó">
      <ul className="rp-list">{measures.map((m) => <li key={m}>{m}</li>)}</ul>
      {nearby.length > 0 && <p className="rp-fine"><b>Cerca del cambio:</b> {nearby.join(' · ')}</p>}
    </Sec>

    <Sec n={3} title="Impacto medido en la zona">
      <ul className="rp-rows">{metrics.map((m) => <li key={m.key}>
        <span className="lbl">{m.label}</span>
        <Diverge value={m.delta_pct!} max={maxPct} good={m.delta === 0 ? true : m.improved} />
        <b className={m.delta === 0 ? '' : m.improved ? 'good' : 'bad'}>{m.delta === 0 ? '0 %' : `${sgn(m.delta_pct!)} %`}</b>
        <small>{display(m.baseline, m.unit).text} → {display(m.proposed, m.unit).text}</small>
      </li>)}</ul>
      <p className="rp-fine">Variación frente a la situación actual. Barra a la derecha: sube; a la izquierda: baja. Verde es favorable y rojo, desfavorable.</p>
    </Sec>

    {trip && <Sec n={4} title="Viaje a viaje">
      <div className="rp-stack" role="img" aria-label={`${pct(trip.share_worse)} demora más, ${pct(same)} igual, ${pct(trip.share_better)} demora menos`}>
        <i className="bad" style={{ flex: trip.share_worse }} /><i style={{ flex: same }} /><i className="good" style={{ flex: trip.share_better }} />
      </div>
      <div className="rp-split"><span className="bad">{pct(trip.share_worse)} demora más</span><span>{pct(same)} igual</span><span className="good">{pct(trip.share_better)} demora menos</span></div>
      <p className="rp-fine">{num(trip.paired_trips, 0)} viajes comparados uno a uno (mismos vehículos, misma semilla). Viaje típico: {sgn(trip.median_delta_s, 0)} s.
        {trip.lost_trips > 0 && <> <b>{num(trip.lost_trips, 0)} viajes ya no alcanzan a terminar</b>, y el promedio no los cuenta.</>}</p>
    </Sec>}

    <Sec n={trip ? 5 : 4} title="Quién gana y quién pierde">
      {worse.length + better.length === 0 ? <p className="rp-fine">Ninguna calle cambia de forma significativa.</p> : <ul className="rp-rows streets">
        {[...worse, ...better].map((e) => <li key={e.edge_id}>
          <span className="lbl">{e.name ?? e.edge_id}{e.is_intervened && <em> · intervenida</em>}</span>
          <Diverge value={e.delta_congestion} max={maxPts} good={e.effect === 'improved'} />
          <b className={e.effect === 'improved' ? 'good' : 'bad'}>{sgn(Math.round(e.delta_congestion * 100), 0)} pts</b>
          <small>{num(e.baseline_speed_kmh)} → {num(e.proposed_speed_kmh)} km/h</small>
        </li>)}
      </ul>}
      <p className="rp-fine">Cambio de congestión por calle, en puntos porcentuales. Se muestran las {worse.length} que más empeoran y las {better.length} que más mejoran.</p>
    </Sec>

    {social.length > 0 && <Sec n={trip ? 6 : 5} title="Social afectado">
      <p className="rp-fine">Servicios públicos junto a calles que empeoran con la medida (a menos de 100 m):</p>
      <ul className="rp-list">{social.slice(0, 6).map(({ service, worse }) => <li key={`${service.name}${service.coordinates}`}><b>{service.name}</b> ({service.kind.toLowerCase()}): {worse[0].name} a {worse[0].metres} m, congestión +{worse[0].deltaPts} pts, {Math.round(worse[0].from)} → {Math.round(worse[0].to)} km/h</li>)}</ul>
      {social.length > 6 && <p className="rp-fine">y {social.length - 6} más</p>}
      <p className="rp-fine">Es el tráfico de las calles de acceso según el modelo; no es un tiempo de respuesta de emergencia.</p>
    </Sec>}

    <Sec n={(trip ? 6 : 5) + (social.length > 0 ? 1 : 0)} title="Sustento técnico">
      {s.rationale.length > 0 && <><b className="rp-sub">Por qué este puntaje</b><ul className="rp-list">{s.rationale.map((r) => <li key={r}>{r}</li>)}</ul></>}
      {warnings.length > 0 && <><b className="rp-sub">Avisos antes de concluir</b>{warnings.map((w) => <p key={w} className="rp-warn">{w}</p>)}</>}
      {assumptions.length > 0 && <><b className="rp-sub">Supuestos de la zona</b><ul className="rp-list">{assumptions.map((a) => <li key={a}>{a}</li>)}</ul></>}
      <b className="rp-sub">Origen y límites</b>
      <p className="rp-fine">{isMock ? 'Cifras ficticias de demostración.' : `Cifras del backend de simulación. Demanda: ${demand}.`} Exploración preliminar: modelo no calibrado; no reemplaza un estudio ni un IMIV.</p>
      <Collapse title="Todos los indicadores"><Results metrics={comparison.metrics} /></Collapse>
    </Sec>

    <Sec n={(trip ? 7 : 6) + (social.length > 0 ? 1 : 0)} title="Descargar">
      <div className="report-actions">
        {isMock
          ? <button className="primary" onClick={onPrint}>Imprimir o guardar como PDF</button>
          : <>
            <button className="primary" disabled={!!busy} onClick={() => get('pdf')}>{busy === 'pdf' ? 'Generando PDF…' : 'Descargar PDF'}</button>
            <button className="secondary" disabled={!!busy} onClick={() => get('html')}>{busy === 'html' ? 'Abriendo…' : 'Abrir versión web'}</button>
          </>}
      </div>
      {note && <p className="report-note" role="alert">{note}</p>}
    </Sec>
  </article>
}
