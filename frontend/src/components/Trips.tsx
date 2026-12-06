import { display, num } from '../format'
import type { TripAnalysis, TripGroup } from '../api'
import { ciText, isNoise, NOISE } from '../significance'

const pct = (v: number) => `${Math.round(v * 100)} %`
const signed = (s: number) => s === 0 ? '0 s' : `${s > 0 ? '+' : '−'}${display(Math.abs(s), 's').text}`

/** Promedio por viaje con su IC 95% (contrato 0.6.0); si es ruido, en gris y sin color de mejora/empeora. */
const Mean = ({ g }: { g: Pick<TripGroup, 'mean_delta_s' | 'mean_delta_ci95_low_s' | 'mean_delta_ci95_high_s' | 'mean_delta_significant'> }) => {
  const ci = ciText(g.mean_delta_ci95_low_s, g.mean_delta_ci95_high_s, 's') ?? undefined
  if (isNoise(g.mean_delta_significant)) return <span className="noise" title={ci}>≈ ruido</span>
  return <span className={g.mean_delta_significant ? (g.mean_delta_s > 0 ? 'bad' : 'good') : ''} title={ci}>{signed(g.mean_delta_s)}</span>
}

/** Comparación viaje a viaje (mismos vehículos antes y después): corrige el sesgo del promedio, que solo cuenta viajes terminados. */
export function Trips({ t }: { t: TripAnalysis }) {
  const same = Math.max(0, 1 - t.share_worse - t.share_better)
  const vehicles = t.groups.filter((g) => !g.key.startsWith('street:'))
  const withCi = [t, ...t.groups].some((g) => g.mean_delta_significant != null)
  const ci = ciText(t.mean_delta_ci95_low_s, t.mean_delta_ci95_high_s, 's')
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
    {t.mean_delta_significant != null && (isNoise(t.mean_delta_significant)
      ? <p className="fine noise">Promedio por viaje: {NOISE.toLowerCase()} ({signed(t.mean_delta_s)}{ci && `; ${ci}`}).</p>
      : <p className="fine">Promedio por viaje: <b><Mean g={t} /></b>{ci && <small> ({ci})</small>}</p>)}
    {t.warnings.map((w) => <p key={w} className="fine warn">{w}</p>)}
    {(vehicles.length > 0 || streets.length > 0) && <details>
      <summary>Por tipo de vehículo y calle de origen</summary>
      <table><thead><tr><th>Grupo</th><th>Viajes</th><th>Mediana</th>{withCi && <th>Promedio</th>}<th>Peor</th><th>Mejor</th></tr></thead>
        <tbody>{[...vehicles, ...streets].map((g) => <tr key={g.key}><th scope="row">{g.label}</th><td>{num(g.paired_trips, 0)}</td><td>{signed(g.median_delta_s)}</td>{withCi && <td><Mean g={g} /></td>}<td className="bad">{pct(g.share_worse)}</td><td className="good">{pct(g.share_better)}</td></tr>)}</tbody></table>
      <small>Las calles se ordenan por la parte de sus viajes que empeora.{withCi && ' «≈ ruido»: el promedio del grupo no se distingue del ruido de la simulación (pasa el cursor para ver el IC 95%).'}</small>
    </details>}
  </section>
}
