import { useState, type ReactNode } from 'react'
import type { Comparison, EdgeImpact, EdgeMetrics, TripGroup } from '../api'
import { levelOf, levels } from '../levels'
import { display, num } from '../format'
import { ciText, isNoise, NOISE } from '../significance'

/* Gráficos del expediente. Todos salen de datos que entrega simulation-api (nada se inventa) y comparten
   las mismas reglas: una sola escala por gráfico, marcas finas, fuente al pie y una tabla equivalente. */

const pct = (v: number) => `${Math.round(v * 100)} %`
const sgn = (v: number, d = 1) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${num(Math.abs(v), d)}`

/** Marco común: título, gráfico (o su tabla), y al pie la fuente con el conmutador de vista. */
export function Chart({ title, note, source, table, children }: { title: string; note?: string; source: string; table?: ReactNode; children: ReactNode }) {
  const [asTable, setAsTable] = useState(false)
  return <figure className="dz-chart">
    <figcaption><b>{title}</b>{note && <small>{note}</small>}</figcaption>
    {asTable && table ? table : children}
    <div className="dz-src"><span>Fuente: {source}</span>
      {table && <button type="button" aria-pressed={asTable} onClick={() => setAsTable(!asTable)}>{asTable ? 'Ver gráfico' : 'Ver tabla'}</button>}</div>
  </figure>
}

/** Barra que sale del centro: a la derecha sube, a la izquierda baja. El color dice si es favorable; el signo, la dirección. */
export function MetricBars({ metrics }: { metrics: Comparison['metrics'] }) {
  const rows = metrics.filter((m) => m.delta_pct != null)
  const max = Math.max(5, ...rows.map((m) => Math.abs(m.delta_pct!)))
  return <ul className="dz-rows" aria-label="Variación por indicador">{rows.map((m) => {
    const w = Math.min(50, (Math.abs(m.delta_pct!) / max) * 50), good = m.delta === 0 || m.improved, noise = isNoise(m.significant)
    const ci = ciText(m.ci95_low, m.ci95_high, m.unit)
    return <li key={m.key} title={`${m.label}: ${display(m.baseline, m.unit).text} → ${display(m.proposed, m.unit).text} (${sgn(m.delta_pct!)} %). Mejor si ${m.better === 'lower' ? 'baja' : 'sube'}.${ci ? ` ${ci}.` : ''}`}>
      <span className="lbl">{m.label}</span>
      <span className="dz-div" aria-hidden><i className={noise ? 'noise' : good ? 'good' : 'bad'} style={m.delta_pct! >= 0 ? { left: '50%', width: `${w}%` } : { right: '50%', width: `${w}%` }} /></span>
      <b className={noise ? 'noise' : m.delta === 0 ? '' : good ? 'good' : 'bad'}>{noise ? '≈ ruido' : m.delta === 0 ? '0 %' : `${sgn(m.delta_pct!)} %`}</b>
      <small>{display(m.baseline, m.unit).text} → {display(m.proposed, m.unit).text}{noise ? ` · ${sgn(m.delta_pct!)} %, ${NOISE.toLowerCase()}` : ci ? ` · ${ci}` : ''}</small>
    </li>
  })}</ul>
}

export function MetricTable({ metrics }: { metrics: Comparison['metrics'] }) {
  return <table className="dz-table"><thead><tr><th>Indicador</th><th>Antes</th><th>Después</th><th>Δ %</th><th>IC 95% de Δ</th></tr></thead>
    <tbody>{metrics.map((m) => <tr key={m.key}>
      <th scope="row">{m.label}<small>mejor si {m.better === 'lower' ? 'baja' : 'sube'}</small></th>
      <td>{display(m.baseline, m.unit).text}</td><td>{display(m.proposed, m.unit).text}</td>
      <td className={isNoise(m.significant) ? 'noise' : m.delta === 0 ? '' : m.improved ? 'good' : 'bad'}>{m.delta_pct == null ? '—' : sgn(m.delta_pct)}</td>
      <td className={isNoise(m.significant) ? 'noise' : ''}>{m.ci95_low == null || m.ci95_high == null ? '—' : `${sgn(m.ci95_low, 1)} a ${sgn(m.ci95_high, 1)} ${m.unit}`}{isNoise(m.significant) && <small>ruido</small>}</td>
    </tr>)}</tbody></table>
}

/** Cuántos tramos de calle hay en cada nivel de congestión, antes y después. */
export function levelCounts(edges: EdgeMetrics[]) {
  const used = edges.filter((e) => (e.vehicles ?? 1) > 0)
  return { total: used.length, counts: levels.map((l) => used.filter((e) => levelOf(e.congestion) === l).length) }
}

export function LevelShift({ before, after }: { before: EdgeMetrics[]; after: EdgeMetrics[] }) {
  const rows = [['Antes', levelCounts(before)], ['Después', levelCounts(after)]] as const
  return <div className="dz-levels">
    {rows.map(([name, { total, counts }]) => <div key={name} className="dz-lvrow">
      <span>{name}</span>
      <div className="dz-seg" role="img" aria-label={`${name}: ${levels.map((l, i) => `${l.label} ${counts[i]}`).join(', ')} de ${total} tramos`}>
        {counts.map((c, i) => c > 0 && <i key={levels[i].label} style={{ flex: c, background: levels[i].color, color: i === 1 ? '#0b0b0b' : '#fff' }} title={`${levels[i].label}: ${num(c, 0)} tramos (${pct(c / total)})`}>{c / total >= 0.1 ? pct(c / total) : ''}</i>)}
      </div>
    </div>)}
    <ul className="dz-legend">{levels.map((l) => <li key={l.label}><i style={{ background: l.color }} />{l.label}</li>)}</ul>
  </div>
}

export function LevelTable({ before, after }: { before: EdgeMetrics[]; after: EdgeMetrics[] }) {
  const a = levelCounts(before), b = levelCounts(after)
  return <table className="dz-table"><thead><tr><th>Nivel</th><th>Antes</th><th>Después</th><th>Cambio</th></tr></thead>
    <tbody>{levels.map((l, i) => <tr key={l.label}><th scope="row">{l.label}</th><td>{num(a.counts[i], 0)}</td><td>{num(b.counts[i], 0)}</td>
      <td className={b.counts[i] === a.counts[i] ? '' : (i >= 2) === (b.counts[i] > a.counts[i]) ? 'bad' : 'good'}>{sgn(b.counts[i] - a.counts[i], 0)}</td></tr>)}</tbody></table>
}

/** Antes → después por calle (velocidad media), con una sola escala de km/h compartida por todas las filas. */
export function Dumbbell({ rows, onSelect }: { rows: EdgeImpact[]; onSelect: (id: string) => void }) {
  if (!rows.length) return <p className="dz-empty">Ninguna calle cambia de forma significativa.</p>
  const max = Math.max(10, Math.ceil(Math.max(...rows.flatMap((r) => [r.baseline_speed_kmh, r.proposed_speed_kmh])) / 10) * 10)
  return <div className="dz-dumb" role="list" aria-label="Velocidad media por calle, antes y después">
    <div className="dz-ticks" aria-hidden>{[0, 0.25, 0.5, 0.75, 1].map((f) => <span key={f} style={{ left: `${f * 100}%` }}>{Math.round(max * f)}</span>)}<em>km/h</em></div>
    {rows.map((r) => {
      const a = (r.baseline_speed_kmh / max) * 100, b = (r.proposed_speed_kmh / max) * 100, worse = r.effect === 'worsened'
      return <button key={r.edge_id} role="listitem" type="button" className={`dz-drow ${worse ? 'bad' : 'good'}`} onClick={() => onSelect(r.edge_id)}
        title={`${r.name ?? r.edge_id}: ${num(r.baseline_speed_kmh)} → ${num(r.proposed_speed_kmh)} km/h · congestión ${pct(r.baseline_congestion)} → ${pct(r.proposed_congestion)}${r.is_intervened ? ' · calle intervenida' : ''}`}>
        <span className="lbl">{r.name ?? r.edge_id}{r.is_intervened && <em>intervenida</em>}</span>
        <span className="track" aria-hidden>
          <i className="link" style={{ left: `${Math.min(a, b)}%`, width: `${Math.abs(a - b)}%` }} />
          <i className="dot before" style={{ left: `${a}%` }} /><i className="dot after" style={{ left: `${b}%` }} />
        </span>
        <b>{worse ? '▼ empeora' : '▲ mejora'}<small>{num(r.baseline_speed_kmh, 0)} → {num(r.proposed_speed_kmh, 0)}</small></b>
      </button>
    })}
    <ul className="dz-legend"><li><i className="dot before" />Antes</li><li><i className="dot after good" />Después, mejora</li><li><i className="dot after bad" />Después, empeora</li></ul>
  </div>
}

export function StreetTable({ rows }: { rows: EdgeImpact[] }) {
  return <table className="dz-table"><thead><tr><th>Calle</th><th>km/h antes</th><th>km/h después</th><th>Congestión</th></tr></thead>
    <tbody>{rows.map((r) => <tr key={r.edge_id}><th scope="row">{r.name ?? r.edge_id}<small>{r.effect === 'worsened' ? 'empeora' : 'mejora'}{r.is_intervened ? ' · intervenida' : ''}</small></th>
      <td>{num(r.baseline_speed_kmh)}</td><td>{num(r.proposed_speed_kmh)}</td>
      <td className={r.effect === 'worsened' ? 'bad' : 'good'}>{pct(r.baseline_congestion)} → {pct(r.proposed_congestion)}</td></tr>)}</tbody></table>
}

/** Parte de los viajes de cada grupo que demora más. Barras en una escala fija de 0 a 100 %, una sola tonalidad. */
export function GroupBars({ groups }: { groups: TripGroup[] }) {
  const rows = [...groups].sort((a, b) => b.share_worse - a.share_worse)
  return <ul className="dz-rows dz-groups" aria-label="Viajes que demoran más, por grupo">{rows.map((g) => <li key={g.key}
    title={`${g.label}: ${num(g.paired_trips, 0)} viajes comparados · ${pct(g.share_worse)} demora más · ${pct(g.share_better)} demora menos · mediana ${sgn(g.median_delta_s, 0)} s`}>
    <span className="lbl">{g.label}<small>{num(g.paired_trips, 0)} viajes</small></span>
    <span className="dz-hbar" aria-hidden><i style={{ width: `${g.share_worse * 100}%` }} /></span>
    <b>{pct(g.share_worse)}</b>
  </li>)}</ul>
}

export function GroupTable({ groups }: { groups: TripGroup[] }) {
  const ci = groups.some((g) => g.mean_delta_significant != null)
  return <table className="dz-table"><thead><tr><th>Grupo</th><th>Viajes</th><th>Demora más</th><th>Demora menos</th><th>Mediana</th>{ci && <th>Promedio (IC 95%)</th>}</tr></thead>
    <tbody>{groups.map((g) => <tr key={g.key}><th scope="row">{g.label}</th><td>{num(g.paired_trips, 0)}</td><td className="bad">{pct(g.share_worse)}</td><td className="good">{pct(g.share_better)}</td><td>{sgn(g.median_delta_s, 0)} s</td>
      {ci && <td className={isNoise(g.mean_delta_significant) ? 'noise' : g.mean_delta_s > 0 ? 'bad' : 'good'}>{isNoise(g.mean_delta_significant) ? '≈ ruido' : `${sgn(g.mean_delta_s, 1)} s`}{g.mean_delta_ci95_low_s != null && g.mean_delta_ci95_high_s != null && <small>{sgn(g.mean_delta_ci95_low_s, 1)} a {sgn(g.mean_delta_ci95_high_s, 1)} s</small>}</td>}</tr>)}</tbody></table>
}
