import { useEffect, useState, type ComponentProps, type KeyboardEvent, type ReactNode } from 'react'
import { api, isMock, type Comparison, type EdgeMetrics, type ReportFormat, type Run, type Schedule, type Zone } from '../api'
import { deliverReport } from '../report'
import { buses } from '../data/buses'
import { display, num } from '../format'
import type { Affected } from '../map/social'
import { Chart, Dumbbell, GroupBars, GroupTable, LevelShift, LevelTable, MetricBars, MetricTable, StreetTable, levelCounts } from './charts'
import { Compare, Impacts, Method } from './ui'
import { ciText, isNoise, methodText, NOISE } from '../significance'
import { Social } from './Social'
import { Collapse } from './Dropdown'

const levelName = { low: 'bajo', medium: 'medio', high: 'alto' }
/** Los ids llevan un prefijo (run_, scn_): lo distintivo está después. */
const short = (id: string) => id.replace(/^[a-z]+_/, '').slice(0, 8)
const pct = (v: number) => `${Math.round(v * 100)} %`
const sgn = (v: number, d = 0) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${num(Math.abs(v), d)}`
export type StreetFilter = 'all' | 'improved' | 'worsened'
export type DossierTab = 'resumen' | 'impacto' | 'viajes' | 'calles' | 'social' | 'metodo' | 'informe'

/** Las pestañas que tiene un resultado: «Viajes» solo existe si el backend trajo el análisis viaje a viaje. */
export const dossierTabs = (hasTrips: boolean, socialCount: number): [DossierTab, string][] => [['resumen', 'Resumen'], ['impacto', 'Impacto'], ...(hasTrips ? [['viajes', 'Viajes'] as [DossierTab, string]] : []),
  ['calles', 'Calles'], ['social', `Social${socialCount ? ` · ${socialCount}` : ''}`], ['metodo', 'Método'], ['informe', 'Informe']]

export type DossierResult = { id: string; title: string; period: Schedule; comparison: Comparison; proposed: EdgeMetrics[]; baseline: EdgeMetrics[]; measures: string[] }

type Props = {
  tab: DossierTab
  result: DossierResult; zone?: Zone; zoneName: string; periodLabel: string
  verdict: string; tone: '' | 'up' | 'down'; conflict: boolean; conclusion: string
  perTrip: number; hours: number; better: number; worse: number
  /** Contrato 0.6.0: el cambio por viaje no se distingue del ruido de la simulación, y su IC 95% en texto. */
  noisy?: boolean; perTripCi?: string | null
  streetFilter: StreetFilter; onFilter: (f: StreetFilter) => void; view: string; onSelect: (id: string) => void
  social: { worse: Affected[]; better: Affected[] }; servicesTotal: number
  warnings: string[]; sectra: string
  rivals: ComponentProps<typeof Compare>['items']; onPick: (id: string) => void; onSuggest: (() => void) | null
  onPrint: () => void
}

/** Datos y límites que valen igual antes y después de simular: se muestran en «Hoy» y en el expediente. */
export function Sources({ zone, sectra }: { zone?: Zone; sectra: string }) {
  return <>
    <p>Exploración preliminar: modelo no calibrado; no reemplaza un estudio ni un IMIV.</p>
    <p>La barra de órdenes interpreta las instrucciones por reglas; las preguntas las responde el asistente (IA si el servidor la tiene conectada, y si no, un resumen por reglas).</p>
    {zone?.assumptions && zone.assumptions.length > 0 && <><b className="sub">Supuestos de la zona (los entrega el backend)</b><ul className="why">{zone.assumptions.map((a) => <li key={a}>{a}</li>)}</ul></>}
    {sectra && <p>{sectra}</p>}
    <p>Pistas, límite de velocidad, apta para bus y ciclo de semáforo: los entrega el modelo de la zona, no son mediciones. Entorno (colegios, metro, ciclovías, paraderos): OpenStreetMap, puede estar incompleto.</p>
    <p>Buses: {buses.source}. Calles: OpenStreetMap. Mapa base: OpenFreeMap, © OpenMapTiles, datos de OpenStreetMap. Semáforo J001311: listado UOCT (2023).</p>
    <p>{isMock ? 'Cifras, fases, pistas y velocidades: supuestas.' : `Cifras del backend de simulación. Demanda: ${zone?.demand_profile}.`}</p>
  </>
}

const when = (iso?: string | null) => iso ? new Date(iso).toLocaleString('es-CL', { dateStyle: 'medium', timeStyle: 'short' }) : '—'
const took = (r: Run) => r.started_at && r.finished_at ? Math.max(0, Math.round((Date.parse(r.finished_at) - Date.parse(r.started_at)) / 1000)) : null

/** Trazabilidad: las dos corridas que se compararon, tal como las registró el backend. */
function RunFacts({ baseId, proposedId }: { baseId: string; proposedId: string }) {
  const [runs, setRuns] = useState<[Run, Run] | null>(null)
  useEffect(() => {
    let live = true
    Promise.all([api.getRun(baseId), api.getRun(proposedId)]).then((r) => { if (live) setRuns(r) }, () => undefined)
    return () => { live = false }
  }, [baseId, proposedId])
  const rows = [['Situación actual (base)', baseId, runs?.[0]], ['Con tu cambio (propuesta)', proposedId, runs?.[1]]] as const
  return <dl className="dz-facts">{rows.map(([label, id, run]) => <div key={label}>
    <dt>{label}</dt>
    <dd><code title={id}>{short(id)}</code>{run ? <> · terminó {when(run.finished_at)}{took(run) != null && <> · duró {display(took(run)!, 's').text}</>}</> : ''}</dd>
  </div>)}</dl>
}

function Download({ scenarioId, onPrint }: { scenarioId: string; onPrint: () => void }) {
  const [busy, setBusy] = useState<ReportFormat | null>(null)
  const [note, setNote] = useState('')
  async function get(format: ReportFormat) {
    setBusy(format); setNote('')
    try { setNote((await deliverReport(scenarioId, format)) ?? '') }
    catch (e) { setNote(e instanceof Error ? e.message : 'No se pudo generar el informe.') }
    finally { setBusy(null) }
  }
  return <>
    <div className="report-actions row">{isMock
      ? <button className="primary" onClick={onPrint}>Imprimir o guardar como PDF</button>
      : <><button className="primary" disabled={!!busy} onClick={() => get('pdf')}>{busy === 'pdf' ? 'Generando PDF…' : 'Descargar PDF'}</button>
        <button className="secondary" disabled={!!busy} onClick={() => get('html')}>{busy === 'html' ? 'Abriendo…' : 'Abrir versión web'}</button></>}</div>
    {note && <p className="report-note" role="alert">{note}</p>}
  </>
}

/** Cabecera fija del panel: qué se simuló y las pestañas para moverse por el resultado (una cosa a la vez). */
export function DossierNav({ tab, tabs, onTab, zone, period, title }: { tab: DossierTab; tabs: [DossierTab, string][]; onTab: (t: DossierTab) => void; zone: string; period: string; title: string }) {
  const move = (e: KeyboardEvent<HTMLElement>) => {
    const i = tabs.findIndex(([id]) => id === tab), step = e.key === 'ArrowRight' ? 1 : e.key === 'ArrowLeft' ? -1 : 0
    if (step) { e.preventDefault(); onTab(tabs[(i + step + tabs.length) % tabs.length][0]) }
  }
  return <div className="dz-top">
    <div className="dz-head"><small>{zone} · {period}</small><h3 title={title}>{title}</h3></div>
    <nav className="dz-tabs" role="tablist" aria-label="Secciones del resultado" onKeyDown={move}>{tabs.map(([id, label]) =>
      <button key={id} id={`dz-tab-${id}`} type="button" role="tab" aria-selected={tab === id} aria-controls="dz-panel" tabIndex={tab === id ? 0 : -1} onClick={() => onTab(id)}>{label}</button>)}</nav>
  </div>
}

/** Un bloque del resultado: título, contenido y, al pie, de dónde sale. */
const Block = ({ n, title, children }: { n?: number; title: string; children: ReactNode }) => <section className="dz-sec"><h4>{n != null && <i>{n}</i>}{title}</h4>{children}</section>

/** Contenido de la pestaña elegida. Cada pestaña muestra una sola cosa, con su fuente a la vista. */
export function Dossier(p: Props) {
  const { result, zone, comparison } = { result: p.result, zone: p.zone, comparison: p.result.comparison }
  const score = comparison.impact_score, trip = comparison.trip_analysis ?? null
  const tm = comparison.metrics.find((m) => m.key === 'avg_travel_time'), done = comparison.metrics.find((m) => m.key === 'throughput')
  const impacts = comparison.edge_impacts
  // «Informe» reúne todas las secciones en un solo documento y no depende de filtros ni de acciones del panel.
  const all = p.tab === 'informe'
  const on = (t: DossierTab) => p.tab === t || all
  let n = 0
  const no = () => all ? ++n : undefined
  const shown = impacts.filter((e) => all || p.streetFilter === 'all' || e.effect === p.streetFilter)
  const top = [...shown].sort((a, b) => Math.abs(b.delta_speed_kmh) - Math.abs(a.delta_speed_kmh)).slice(0, 8)
  const same = trip ? Math.max(0, 1 - trip.share_worse - trip.share_better) : 0
  const base = levelCounts(result.baseline), prop = levelCounts(result.proposed)
  const heavy = (c: { counts: number[] }) => c.counts[2] + c.counts[3]
  const runs = `corridas ${short(comparison.baseline_run_id)} (base) y ${short(comparison.proposed_run_id)} (propuesta)`
  const groups = trip?.groups ?? []

  return <article key={p.tab} id="dz-panel" className="dossier" role="tabpanel" aria-labelledby={`dz-tab-${p.tab}`}>
    {all && <div className="dz-reportbar"><div><b>Informe de la simulación</b><small>Todo el resultado en un solo documento. El PDF del servidor es otro formato, con las mismas cifras.</small></div>
      <Download scenarioId={result.id} onPrint={p.onPrint} /></div>}
    {on('resumen') && <>
      <Block n={no()} title="Decisión">
        <div className="dz-decision">
          <b className={`dz-score ${p.tone}`}>{score.score}<small>/100</small></b>
          <div><p className={`dz-verdict ${p.conflict ? 'mixed' : p.tone}`}>{p.conflict ? 'No concluyente' : p.verdict}</p><p className="dz-lead">{p.conclusion}</p></div>
        </div>
        <div className="dz-scale" role="img" aria-label={`Puntaje ${score.score} de 100; 50 es neutro`}><i className="mid" /><b style={{ left: `${Math.max(0, Math.min(100, score.score))}%` }} /></div>
        <div className="dz-ticks2"><span>0 · empeora</span><span>50 · neutro</span><span>100 · mejora</span></div>
        {tm && tm.delta !== 0 && <div className={`dz-impact ${p.conflict ? 'mixed' : !p.tone || p.noisy ? 'flat' : tm.improved ? 'up' : 'down'}`}>
          {p.noisy
            ? <><b>{NOISE}</b><span>El promedio por viaje cambia {display(Math.abs(p.perTrip), 's').text}, dentro del margen de la simulación{p.perTripCi && ` (${p.perTripCi})`}. No lo tomes como ahorro ni como pérdida.</span></>
            : p.conflict
            ? <><b>No concluyente</b><span>El promedio por viaje cambia {display(Math.abs(p.perTrip), 's').text}, pero las calles apuntan al lado contrario. No lo tomes como {tm.improved ? 'ahorro' : 'pérdida'}: revisa los avisos en «Método».</span></>
            : <><b>{display(Math.abs(p.perTrip), 's').text} {tm.improved ? 'menos' : 'más'} por viaje</b>
              {p.perTripCi && <span>Cambio por viaje, {p.perTripCi}</span>}
              <span>≈ {num(Math.abs(p.hours))} horas de viaje {p.hours >= 0 ? 'ahorradas' : 'perdidas'} entre los {trip ? `${num(trip.paired_trips, 0)} viajes comparados uno a uno` : `${num(done?.baseline ?? 0, 0)} viajes simulados (estimado)`}</span></>}
          <em><b className="good">{p.better} {p.better === 1 ? 'calle mejora' : 'calles mejoran'}</b><b className="bad">{p.worse} {p.worse === 1 ? 'empeora' : 'empeoran'}</b></em>
        </div>}
        <b className="dz-sub">Por qué este puntaje</b>
        <p className="dz-fine">Riesgo {levelName[score.risk]} · complejidad {levelName[score.complexity]}</p>
        {score.rationale.length > 0 && <ul className="dz-list">{score.rationale.map((r) => <li key={r}>{r}</li>)}</ul>}
        <p className="dz-source">Fuente: puntaje calculado por simulation-api con reglas deterministas; no lo calcula una IA.</p>
      </Block>
      <Block n={no()} title="Qué se evaluó">
        <ul className="dz-list">{result.measures.map((m) => <li key={m}>{m}</li>)}</ul>
        <dl className="dz-facts"><div><dt>Zona</dt><dd>{p.zoneName}</dd></div><div><dt>Periodo</dt><dd>{p.periodLabel}</dd></div>{comparison.method && <div><dt>Simulación</dt><dd>{methodText(comparison.method)}</dd></div>}<div><dt>Se compara con</dt><dd>La situación actual de la zona, con la misma demanda</dd></div></dl>
        <p className="dz-source">Fuente: escenario <code title={result.id}>{short(result.id)}</code> de simulation-api.</p>
      </Block>
      {!all && (p.rivals.length > 1 || p.onSuggest) && <Block title="Alternativas">
        {p.rivals.length > 1 && <Compare items={p.rivals} shown={result.id} onPick={p.onPick} />}
        {p.onSuggest && <button type="button" className="suggest" onClick={p.onSuggest}><span>Probar otra alternativa<small>Sugerencia por reglas</small></span></button>}
      </Block>}
    </>}

    {on('impacto') && <>
      <Block n={no()} title="Impacto medido en la zona">
        <Chart title="Variación por indicador" note="frente a la situación actual" source={runs} table={<MetricTable metrics={comparison.metrics} />}>
          <MetricBars metrics={comparison.metrics} />
          <p className="dz-fine">Barra a la derecha: sube; a la izquierda: baja. Verde es favorable y rojo, desfavorable; el signo da la dirección. Gris: {NOISE.toLowerCase()} (el intervalo de confianza 95% incluye el 0).</p>
          <Method method={comparison.method} />
        </Chart>
      </Block>
      <Block n={no()} title="Estado de la red">
        <Chart title="Tramos por nivel de congestión" note={`${num(base.total, 0)} tramos con tráfico`} source={`estado de cada tramo al final de las ${runs}`} table={<LevelTable before={result.baseline} after={result.proposed} />}>
          <LevelShift before={result.baseline} after={result.proposed} />
          <p className="dz-takeaway">Tramos en Alto o Crítico: <b>{num(heavy(base), 0)} → {num(heavy(prop), 0)}</b> <span className={heavy(prop) > heavy(base) ? 'bad' : heavy(prop) < heavy(base) ? 'good' : ''}>({sgn(heavy(prop) - heavy(base))})</span></p>
        </Chart>
      </Block>
    </>}

    {on('viajes') && trip && <Block n={no()} title="Viaje a viaje">
      <Chart title="Qué pasa con cada viaje" note={`${num(trip.paired_trips, 0)} viajes comparados`} source={`comparación pareada de los mismos vehículos, ${runs}`} table={<GroupTable groups={groups} />}>
        <div className="dz-stack" role="img" aria-label={`${pct(trip.share_worse)} demora más, ${pct(same)} igual, ${pct(trip.share_better)} demora menos`}>
          <i className="bad" style={{ flex: trip.share_worse }} /><i style={{ flex: same }} /><i className="good" style={{ flex: trip.share_better }} />
        </div>
        <div className="dz-split"><span className="bad">▲ {pct(trip.share_worse)} demora más</span><span>{pct(same)} igual</span><span className="good">▼ {pct(trip.share_better)} demora menos</span></div>
        <p className={`dz-fine${isNoise(trip.mean_delta_significant) ? ' noise' : ''}`}>Promedio por viaje: <b>{sgn(trip.mean_delta_s, 1)} s</b>
          {isNoise(trip.mean_delta_significant) ? <> · {NOISE.toLowerCase()}{ciText(trip.mean_delta_ci95_low_s, trip.mean_delta_ci95_high_s, 's') && ` (${ciText(trip.mean_delta_ci95_low_s, trip.mean_delta_ci95_high_s, 's')})`}</>
            : ciText(trip.mean_delta_ci95_low_s, trip.mean_delta_ci95_high_s, 's') && <> · {ciText(trip.mean_delta_ci95_low_s, trip.mean_delta_ci95_high_s, 's')}</>}</p>
        <p className="dz-fine">Viaje típico (mediana): <b>{sgn(trip.median_delta_s)} s</b>
          {trip.lost_trips > 0 && <> · <b className="bad">{num(trip.lost_trips, 0)} viajes ya no alcanzan a terminar</b> y el promedio no los cuenta</>}
          {trip.new_trips > 0 && <> · {num(trip.new_trips, 0)} que antes no terminaban ahora sí</>}</p>
        {groups.length > 0 && <><b className="dz-sub">Viajes que demoran más, por grupo</b><GroupBars groups={groups} /></>}
      </Chart>
    </Block>}

    {on('calles') && <Block n={no()} title="Calles que cambian">
      {!all && <div className="dz-chips" role="group" aria-label="Filtrar calles">{([['all', `Todas (${impacts.length})`], ['improved', `Mejoran (${p.better})`], ['worsened', `Empeoran (${p.worse})`]] as const).map(([k, l]) =>
        <button key={k} type="button" aria-pressed={p.streetFilter === k} onClick={() => p.onFilter(k)}>{l}</button>)}</div>}
      {!all && <p className="dz-fine">{p.view === 'changes' ? 'El filtro también atenúa el resto en el mapa.' : 'Cambia a la vista «Cambios» para verlo en el mapa.'}</p>}
      <Chart title="Velocidad media, antes y después" note={`las ${top.length} que más cambian`} source={`efecto por calle de simulation-api, ${runs}`} table={<StreetTable rows={top} />}>
        <Dumbbell rows={top} onSelect={p.onSelect} />
      </Chart>
      {!all && shown.length > top.length && <Collapse title={`Ver las ${shown.length} calles`}><Impacts impacts={shown} onSelect={p.onSelect} limit={60} /></Collapse>}
    </Block>}

    {on('social') && <Block n={no()} title="Social afectado">
      <Social worse={p.social.worse} better={p.social.better} total={p.servicesTotal} onSelect={p.onSelect} />
    </Block>}

    {on('metodo') && <Block n={no()} title="Método, límites y trazabilidad">
      {comparison.method && <><b className="dz-sub">Réplicas y ventana</b><p className="dz-fine">{methodText(comparison.method)}. Cada indicador trae su intervalo de confianza 95%, calculado con la diferencia por réplica; si incluye el 0, se muestra «{NOISE.toLowerCase()}» y no cuenta para el puntaje.</p></>}
      <b className="dz-sub">Corridas comparadas</b>
      <RunFacts baseId={comparison.baseline_run_id} proposedId={comparison.proposed_run_id} />
      <p className="dz-fine">Simulación microscópica de tráfico ejecutada por simulation-api. La API no declara qué motor usó cada corrida: si el servidor cae al motor simulado, las cifras no son de SUMO.</p>
      {p.warnings.length > 0 && <><b className="dz-sub">Avisos antes de concluir · {p.warnings.length}</b>{p.warnings.map((w) => <p key={w} className="dz-warn">{w}</p>)}</>}
      <b className="dz-sub">Datos y supuestos</b>
      <div className="dz-sources"><Sources zone={zone} sectra={p.sectra} /></div>
    </Block>}


  </article>
}
