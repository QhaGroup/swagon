import { Collapse } from './Dropdown'
import { display, num } from '../format'
import type { TripAnalysis } from '../api'

const pct = (v: number) => `${Math.round(v * 100)} %`
const signed = (s: number) => s === 0 ? '0 s' : `${s > 0 ? '+' : '−'}${display(Math.abs(s), 's').text}`

/** Comparación viaje a viaje (mismos vehículos antes y después): corrige el sesgo del promedio, que solo cuenta viajes terminados. */
export function Trips({ t }: { t: TripAnalysis }) {
  const same = Math.max(0, 1 - t.share_worse - t.share_better)
  const vehicles = t.groups.filter((g) => !g.key.startsWith('street:'))
  const streets = t.groups.filter((g) => g.key.startsWith('street:')).sort((a, b) => b.share_worse - a.share_worse).slice(0, 5)
  return <section className="trips" aria-label="Comparación viaje a viaje">
    <h3>Viaje a viaje<small>{num(t.paired_trips, 0)} viajes comparados</small></h3>
    <div className="bar" role="img" aria-label={`${pct(t.share_worse)} demora más, ${pct(same)} igual, ${pct(t.share_better)} demora menos`}>
      <i className="bad" style={{ flex: t.share_worse }} /><i style={{ flex: same }} /><i className="good" style={{ flex: t.share_better }} />
    </div>
    <div className="split"><span className="bad">{pct(t.share_worse)} demora más</span><span>{pct(same)} igual</span><span className="good">{pct(t.share_better)} demora menos</span></div>
    <p className="fine">Viaje típico (mediana): <b>{signed(t.median_delta_s)}</b>
      {t.lost_trips > 0 && <> · <b className="bad">{num(t.lost_trips, 0)} viajes ya no alcanzan a terminar</b></>}
      {t.new_trips > 0 && <> · {num(t.new_trips, 0)} que antes no terminaban ahora sí</>}</p>
    {t.warnings.map((w) => <p key={w} className="fine warn">{w}</p>)}
    {(vehicles.length > 0 || streets.length > 0) && <Collapse title="Por tipo de vehículo y calle de origen">
      <table><thead><tr><th>Grupo</th><th>Viajes</th><th>Mediana</th><th>Peor</th><th>Mejor</th></tr></thead>
        <tbody>{[...vehicles, ...streets].map((g) => <tr key={g.key}><th scope="row">{g.label}</th><td>{num(g.paired_trips, 0)}</td><td>{signed(g.median_delta_s)}</td><td className="bad">{pct(g.share_worse)}</td><td className="good">{pct(g.share_better)}</td></tr>)}</tbody></table>
      <small>Las calles se ordenan por la parte de sus viajes que empeora.</small>
    </Collapse>}
  </section>
}
