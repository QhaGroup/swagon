import { useEffect, useState } from 'react'
import { AnimatePresence, MotionConfig, motion } from 'motion/react'
import { api, isMock, waitRun, type Comparison, type EdgeMetrics, type Intervention, type InterventionType, type MapResponse, type Run, type Scenario, type Schedule, type Zone } from './api'
import { TrafficMap, type MapMode } from './map/TrafficMap'
import { CountUp } from './components/CountUp'
import { Compare, Impacts, Method, Results, Segmented, schedules } from './components/ui'
import { Editor } from './components/Editor'
import { Presets, type Measure } from './components/Presets'
import { examplesFor, interpret, isQuestion, shortName } from './ask'
import { display, num } from './format'
import { ciText, isNoise, NOISE, toneOf } from './significance'
import { layerOptions, legendOf, type Layer } from './layers'
import { groups, type Nearby } from './map/context'
import { Surroundings } from './components/Surroundings'
import { ReportTab } from './components/ReportTab'
import { Trips } from './components/Trips'
import type { AssistantState } from './components/Assistant'

const presetIcon = (type?: string): IconName => type === 'BUS_LANE' ? 'bus' : type === 'TRAFFIC_LIGHT_TIMING' ? 'traffic' : 'road'
import { caveats, conclusion } from './conclusion'
import { greens, phaseName } from './components/phases'
import { ZoneCards } from './components/ZoneCards'
import { Report } from './components/Report'
import { CommandBar } from './components/CommandBar'
import { LIGHT, setAnchor } from './map/geometry'
import { buses } from './data/buses'
import { Icon } from './components/Icon'
import { Logo } from './components/Logo'
import { Loader } from './components/Loader'
import { Pitch } from './components/Pitch'
import SpotlightCard from './components/reactbits/SpotlightCard'
import type { IconName } from './components/icons'
import { levels, levelOf } from './levels'

type Change = { key: string; label: string; value: Intervention }
type Result = { id: string; title: string; period: Schedule; comparison: Comparison; proposed: EdgeMetrics[]; baseline: EdgeMetrics[]; measures: string[] }

const none: EdgeMetrics[] = []
const kinds: Record<InterventionType['type'], IconName> = { BUS_LANE: 'bus', LANE_CLOSURE: 'road', SPEED_LIMIT: 'traffic', TRAFFIC_LIGHT_TIMING: 'light' }

export default function App() {
  const [data, setData] = useState<MapResponse | null>(null)
  const [zones, setZones] = useState<Zone[]>([])
  const [zoneId, setZoneId] = useState('')
  const [schedule, setSchedule] = useState<Schedule>('morning_peak')
  const [catalog, setCatalog] = useState<InterventionType[]>([])
  const [type, setType] = useState<InterventionType['type'] | null>(null)
  const [selected, setSelected] = useState<string | null>(null)
  const [changes, setChanges] = useState<Change[]>([])
  const [progress, setProgress] = useState<number | null>(null)
  const [history, setHistory] = useState<Result[]>([])
  const [shown, setShown] = useState<string | null>(null)
  const [today, setToday] = useState<EdgeMetrics[]>([])
  const [updating, setUpdating] = useState(false)
  const [todayMetrics, setTodayMetrics] = useState<NonNullable<Run['metrics']>>([])
  const [understood, setUnderstood] = useState<string | null>(null)
  const [askError, setAskError] = useState('')
  const [mode, setMode] = useState<MapMode>('traffic')
  const [layer, setLayer] = useState<Layer>('congestion')
  const [context, setContext] = useState<string[]>([])
  const [nearby, setNearby] = useState<Nearby[]>([])
  const [assistant, setAssistant] = useState<AssistantState | null>(null)
  const [aMin, setAMin] = useState(false)
  const minimize = () => { if (assistant && !assistant.loading) setAMin(true) }
  const [intro, setIntro] = useState(true)
  const [step, setStep] = useState(0)
  const [view, setView] = useState<'baseline' | 'proposed' | 'changes'>('changes')
  const [error, setError] = useState('')
  const [report, setReport] = useState(false)
  const [presets, setPresets] = useState<Scenario[]>([])
  useEffect(() => {
    let live = true
    setPresets([])
    // Un backend sin escenarios precargados no debe romper la app.
    if (zoneId) api.listPresets(zoneId).then((p) => { if (live) setPresets(p) }, () => {})
    return () => { live = false }
  }, [zoneId])
  useEffect(() => {
    Promise.all([api.listZones(), api.getCatalog()]).then(([z, c]) => {
      setZones(z); setCatalog(c)
      // Parte por la zona que contiene el cruce de la demo.
      const here = z.find(({ bbox }) => LIGHT[0] >= bbox[0] && LIGHT[1] >= bbox[1] && LIGHT[0] <= bbox[2] && LIGHT[1] <= bbox[3])
      setZoneId((here ?? z[0])?.id ?? '')
    }, (e: Error) => setError(e.message))
  }, [])
  useEffect(() => {
    if (zoneId) api.getMap(zoneId).then((m) => { setAnchor(m); setData(m) }, (e: Error) => setError(e.message))
  }, [zoneId])
  const zone = zones.find((z) => z.id === zoneId)

  // Situación actual: se muestra al abrir, antes de proponer nada.
  useEffect(() => {
    if (!zone) return
    let live = true
    setUpdating(true)
    // El contrato no tiene periodo: el simulador de demo lo toma del último escenario creado.
    const ready = isMock ? api.createScenario({ zone_id: zone.id, name: 'Periodo', interventions: [], schedule }) : Promise.resolve()
    ready.then(() => api.startRun(zone.baseline_scenario_id)).then((r) => waitRun(r.id, () => {})).then((r) => { if (live) setTodayMetrics(r.metrics ?? []); return api.getEdges(r.id) })
      .then((e) => { if (live) { setToday(e); setUpdating(false) } }, (e: Error) => { setError(e.message); setUpdating(false) })
    return () => { live = false }
  }, [schedule, zone])

  const busy = progress !== null
  const result = history.find((h) => h.id === shown) ?? null
  const [tab, setTab] = useState<'resumen' | 'viajes' | 'calles' | 'informe'>('resumen')
  const [streetFilter, setStreetFilter] = useState<'all' | 'improved' | 'worsened'>('all')
  // Cada resultado nuevo se abre en el resumen, sin filtros heredados.
  useEffect(() => { setTab('resumen'); setStreetFilter('all') }, [result?.id])
  const edit = (next: Change[]) => { setChanges(next); setShown(null); setUnderstood(null); setAskError('') }

  /** `saved` es un escenario ya creado en el backend (los del guion). */
  async function simulate(measures: Change[], title: string, saved?: string) {
    setError(''); setShown(null); setSelected(null); setType(null); setProgress(0); setStep(0)
    try {
      const body = { zone_id: zoneId, name: title.slice(0, 100), interventions: measures.map((c) => c.value) }
      // `schedule` no está en el contrato: solo se usa con datos simulados.
      const sc = saved ? { id: saved } : await api.createScenario(isMock ? { ...body, schedule } : body)
      setStep(1)
      const base = await waitRun((await api.startRun(zone!.baseline_scenario_id)).id, (p) => setProgress(p / 2))
      setStep(2)
      const run = await waitRun((await api.startRun(sc.id)).id, (p) => setProgress(0.5 + p / 2))
      setStep(3)
      const [comparison, proposed, baseline] = await Promise.all([api.getComparison(sc.id), api.getEdges(run.id), api.getEdges(base.id)])
      setHistory((h) => [{ id: sc.id, title, period: schedule, comparison, proposed, baseline, measures: measures.map((c) => c.label) }, ...h].slice(0, 3))
      setShown(sc.id); setToday(baseline); setView('changes')
    } catch (e) {
      setError((e as Error).message)
    } finally { setProgress(null) }
  }

  function runPreset(p: Scenario) {
    const list = p.interventions.map((value) => ({ key: crypto.randomUUID(), label: value.summary ?? p.name, value }))
    setChanges(list); setUnderstood(null); setAskError('')
    simulate(list, p.name, p.id)
  }

  /** Preguntas al asistente de Cristobal (POST /assistant/ask): con IA o, si no está, resumen determinista. */
  async function askAi(text: string) {
    setAssistant({ loading: true }); setAMin(false); setUnderstood(null)
    try {
      const answer = await api.askAssistant({ question: text, zone_id: zoneId, selected_edge_id: feature?.properties.kind === 'edge' ? feature.properties.id : null, scenario_id: result?.id ?? null })
      setAssistant({ loading: false, answer })
    } catch (e) { setAssistant({ loading: false, error: (e as Error).message }) }
  }
  const tryScenario = (id: string) => { const p = presets.find((x) => x.id === id); if (p) { setAssistant(null); runPreset(p) } }

  async function ask(text: string) {
    if (!text.trim() || !data || busy) return
    setAskError(''); setUnderstood(null); setReport(false); setAssistant(null)
    if (!isMock && isQuestion(text)) return askAi(text)
    try {
      let m: Measure
      try { m = await interpret(text, data, zoneId) }
      catch (e) { if (isMock) throw e; return askAi(text) }
      const next = [{ key: crypto.randomUUID(), ...m }]
      setUnderstood(m.label); setChanges(next)
      await simulate(next, m.label)
    } catch (e) { setAskError((e as Error).message) }
  }

  if (!data) return <MotionConfig reducedMotion="user"><main className="center">{error && <p role="alert">{error}</p>}</main></MotionConfig>
  const feature = data.features.find((f) => f.properties.id === selected)
  // Datos de bus del GTFS: calzan con los ids de calle de la demo, no con los de otro backend.
  const bus = selected ? buses.streets[selected]?.[schedule] : undefined
  const options = catalog.filter((c) => c.target_kind === feature?.properties.kind && (c.type !== 'BUS_LANE' || feature?.properties.allows_bus_lane))
  const edges = (result ? (view === 'baseline' ? result.baseline : result.proposed) : today)
  // Un semáforo se abre directo en edición.
  const select = (id: string) => { minimize(); if (!busy) { setSelected(id); setUnderstood(null); setAskError(''); setType(data.features.find((f) => f.properties.id === id)?.properties.kind === 'traffic_light' ? 'TRAFFIC_LIGHT_TIMING' : null); setShown(null); setError(''); setIntro(false) } }
  // Una medida del mismo tipo sobre el mismo elemento reemplaza a la anterior.
  const target = (v: Intervention) => `${v.type}:${v.type === 'SPEED_LIMIT' ? v.params.edge_ids.join() : v.type === 'TRAFFIC_LIGHT_TIMING' ? v.params.tls_id : v.params.edge_id}`
  const addAll = (measures: Measure[]) => {
    const keys = measures.map((m) => target(m.value))
    edit([...changes.filter((c) => !keys.includes(target(c.value))), ...measures.map((m) => ({ key: crypto.randomUUID(), ...m }))])
  }
  const add = (value: Intervention, label: string) => { addAll([{ value, label }]); setType(null) }

  const nameOf = (id: string) => data.features.find((f) => f.properties.id === id)?.properties.name ?? id
  // Solo calles con nombre y a la vista del cruce (unos 200 m).
  const named = new Set(data.features.filter((f) => f.properties.kind === 'edge' && f.properties.name
    && (f.geometry.coordinates as number[][]).some(([x, y]) => Math.hypot((x - LIGHT[0]) * 92900, (y - LIGHT[1]) * 111000) < 200)).map((f) => f.properties.id))
  // Peor primero; se ignoran tramos casi sin vehículos y se deja uno por nombre de calle.
  const ranking = [...today].filter((e) => named.has(e.edge_id) && (e.vehicles ?? 30) >= 30).sort((x, y) => y.congestion - x.congestion)
    .filter((e, i, all) => all.findIndex((o) => nameOf(o.edge_id) === nameOf(e.edge_id)) === i)
  // El problema principal se busca primero entre las avenidas.
  const worst = ranking.find((e) => /^(Av\.|Avenida)/.test(nameOf(e.edge_id))) ?? ranking[0]
  const light = data.features.filter((f) => f.properties.kind === 'traffic_light')
    .map((f) => ({ f, d: Math.hypot(...(f.geometry.coordinates as number[]).map((v, i) => v - LIGHT[i])) })).sort((x, y) => x.d - y.d)[0]?.f
  const metrics = result?.comparison.metrics ?? []
  const travel = todayMetrics.find((m) => m.key === 'avg_travel_time')?.value ?? 0
  const stopped = travel > 0 ? Math.round(((todayMetrics.find((m) => m.key === 'avg_waiting_time')?.value ?? 0) / travel) * 100) : 0
  // Magnitud del cambio: segundos por viaje y, con los viajes terminados, horas de viaje del conjunto simulado.
  const tm = metrics.find((m) => m.key === 'avg_travel_time'), done = metrics.find((m) => m.key === 'throughput')
  // Con el análisis viaje a viaje del backend la magnitud sale de los mismos vehículos; si no, del promedio de la zona.
  const trip = result?.comparison.trip_analysis ?? null
  const perTrip = trip ? -trip.mean_delta_s : tm ? tm.baseline - tm.proposed : 0
  const hours = trip ? (perTrip * trip.paired_trips) / 3600 : tm && done ? (perTrip * done.baseline) / 3600 : 0
  // Contrato 0.6.0: si el backend dice que ese cambio no se distingue del ruido, no se presenta como ahorro ni pérdida.
  const noisy = isNoise(trip ? trip.mean_delta_significant : tm?.significant)
  const perTripCi = trip ? ciText(trip.mean_delta_ci95_low_s, trip.mean_delta_ci95_high_s, 's') : tm ? ciText(tm.ci95_low, tm.ci95_high, tm.unit) : null
  const score = result?.comparison.impact_score
  const impacts = result?.comparison.edge_impacts ?? []
  const warnings = [...caveats(metrics, impacts), ...(trip?.warnings ?? [])]
  // El promedio de la zona y las calles se contradicen: no se presenta como ahorro (sesgo de composición).
  const better = impacts.filter((e) => e.effect === 'improved').length, worse = impacts.length - better
  const conflict = !!tm && tm.delta !== 0 && !noisy && (tm.improved ? better === 0 && worse > 0 : worse === 0 && better > 0)
  const tone = !score || (score.score >= 48 && score.score <= 52) ? '' : score.score > 52 ? 'up' : 'down'
  const verdict = tone === 'up' ? 'Mejora la zona' : tone === 'down' ? 'Empeora la zona' : 'Sin cambio relevante'
  const levelName = { low: 'bajo', medium: 'medio', high: 'alto' }

  const rivals = result ? history.filter((h) => h.period === result.period) : []
  // El filtro de la pestaña «Calles» también atenúa el resto en el mapa.
  const effects = result && view === 'changes' && mode === 'traffic' ? Object.fromEntries(impacts.filter((e) => streetFilter === 'all' || e.effect === streetFilter).map((e) => [e.edge_id, e.effect])) : null
  const at = (t: typeof tab) => !result || tab === t
  const tabs: [typeof tab, string][] = [['resumen', 'Resumen'], ['viajes', 'Viajes'], ['calles', 'Calles'], ['informe', 'Informe']]
  const shownImpacts = impacts.filter((e) => streetFilter === 'all' || e.effect === streetFilter)
  // La licencia de estos datos exige citar la fuente (ver simulation-api/README.md).
  const sectra = !isMock && zoneId === 'providencia-oriente' ? 'Demanda de autos repartida según flujos SECTRA, publicados por el Observatorio de Ciudades UC (CC BY-NC 4.0, uso no comercial). Es una estimación, no conteos observados.' : ''
  const hasBus = data.features.some((f) => buses.streets[f.properties.id])

  const editing = !busy && !result && (!!feature || changes.length > 0)
  const restart = () => { edit([]); setSelected(null); setType(null); setError('') }
  // Ajustar vuelve a las opciones de la calle ya intervenida, sin perder la propuesta.
  const adjust = () => {
    const v = changes[0]?.value
    setShown(null); setType(null)
    setSelected(!v ? null : v.type === 'SPEED_LIMIT' ? v.params.edge_ids[0] : v.type === 'TRAFFIC_LIGHT_TIMING' ? v.params.tls_id : v.params.edge_id)
  }
  const changeZone = (id: string) => { if (id === zoneId) return; restart(); setHistory([]); setToday([]); setTodayMetrics([]); setMode('traffic'); setLayer('congestion'); setContext([]); setNearby([]); setData(null); setZoneId(id) }
  // Sugerencia por reglas fijas (no es IA): más verde en el cruce; si ya se probó, pista bus o 40 km/h.
  async function suggest() {
    if (!result) return
    setError(''); setUnderstood(null)
    try {
      // La sugerencia apunta a la calle con el problema, no a la recién intervenida.
      const street = worst?.edge_id
      const tried = changes.some((c) => c.value.type === 'TRAFFIC_LIGHT_TIMING')
      let next: Measure | undefined
      if (!tried && light) {
        const detail = await api.getTrafficLight(zoneId, light.properties.id)
        const wanted = street ? shortName(nameOf(street)) : ''
        const phase = greens(detail).find((f) => wanted.includes(phaseName(f))) ?? greens(detail)[0]
        if (phase) next = { label: `Sugerencia: +10 s de verde a ${phaseName(phase)}`, value: { type: 'TRAFFIC_LIGHT_TIMING', params: { tls_id: light.properties.id, phase_durations: [{ index: phase.index, duration_s: Math.min(180, phase.duration_s + 10) }] } } }
      }
      if (!next && worst) {
        const bus = data!.features.find((f) => f.properties.id === worst.edge_id)?.properties.allows_bus_lane
        next = bus ? { label: `Sugerencia: pista solo bus en ${nameOf(worst.edge_id)}`, value: { type: 'BUS_LANE', params: { edge_id: worst.edge_id, lane_index: 0 } } }
          : { label: `Sugerencia: 40 km/h en ${nameOf(worst.edge_id)}`, value: { type: 'SPEED_LIMIT', params: { edge_ids: [worst.edge_id], speed_kmh: 40 } } }
      }
      if (!next) throw new Error('No encontré otra alternativa para sugerir.')
      const list = [{ key: crypto.randomUUID(), ...next }]
      setChanges(list)
      await simulate(list, next.label)
    } catch (e) { setError((e as Error).message) }
  }
  const run = () => simulate(changes, changes.map((c) => c.label).join(' + '))
  // El mapa muestra pocas etiquetas: la calle en foco o el problema; al comparar, las más afectadas.
  const targets = changes.flatMap(({ value }) => value.type === 'SPEED_LIMIT' ? value.params.edge_ids : value.type === 'TRAFFIC_LIGHT_TIMING' ? [] : [value.params.edge_id])
  const labels = result ? [...new Set([...targets, ...impacts.map((e) => e.edge_id)])].slice(0, 4) : [selected ?? worst?.edge_id ?? '']

  return <MotionConfig reducedMotion="user"><main>
    <TrafficMap key={data.zone.id} data={data} onReady={() => document.getElementById('backdrop')?.classList.add('gone')} edges={edges} selected={selected} onSelect={select} intro={intro} labels={labels}
      focus={result ? labels : null} aside={report && !!result}
      intervened={changes.flatMap(({ value }) => value.type === 'SPEED_LIMIT' ? value.params.edge_ids : value.type === 'TRAFFIC_LIGHT_TIMING' ? [value.params.tls_id] : [value.params.edge_id])}
      mode={mode} layer={layer} context={context} onNearby={setNearby} before={result && view !== 'baseline' ? result.baseline : none} effects={effects} mentioned={assistant?.answer?.affected_edges ?? []} onUserMove={minimize}
      busFlow={Object.fromEntries(Object.entries(buses.streets).map(([id, p]) => [id, p[schedule].busesPerHour]))} />

    <AnimatePresence>{intro && <motion.div key="welcome" className="welcome" exit={{ opacity: 0, transition: { duration: .45, delay: .1 } }}>
      <motion.div className="tilt" initial={{ opacity: 0, y: 40 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -30 }} transition={{ type: 'spring', stiffness: 220, damping: 22 }}>
        <div className="hero">
        <Logo size={64} />
        {zones.length < 2 && <span className="eyebrow"><Icon name="pin" size={14} />{data.zone.name}</span>}
        <h1 className="sr">Swagon: prueba un cambio en la calle antes de hacerlo</h1>
        {zones.length > 1 ? <ZoneCards zones={zones} onPick={(id) => { setIntro(false); changeZone(id) }} />
          : <button className="primary" autoFocus onClick={() => setIntro(false)}>Comenzar<Icon name="arrow" /></button>}
        <p className="hint">Toca una calle, cámbiale algo y mira qué pasa.</p>
        {isMock && <small>Versión de demostración: las cifras de tráfico son ficticias.</small>}
      </div></motion.div>
      <Pitch />
    </motion.div>}</AnimatePresence>
    {!intro && <>
      <header className="topbar">
        <Logo />
        <span className={`pill${zones.length > 1 ? '' : ' info'}`}><Icon name="pin" />{zones.length > 1 ? <select aria-label="Zona" value={zoneId} disabled={busy} onChange={(e) => { setReport(false); changeZone(e.target.value) }}>{zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}</select> : data.zone.name}</span>
        <label className={`pill${isMock ? '' : ' info'}`}><Icon name="clock" />
          <select hidden={!isMock} aria-label="Periodo" value={schedule} disabled={busy || !isMock} onChange={(e) => { setSchedule(e.target.value as Schedule); setShown(null); setSelected(null); setType(null) }}>{schedules.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>{!isMock && zone?.demand_profile.split(' (')[0]}
        </label>
        {isMock && <b className="badge">Datos ficticios</b>}
      </header>
      {/* Qué miro en el mapa: comparación (con resultado), capa y modo. */}
      {!busy && <div className={`mapbar layers${result && !busy && tab === 'informe' ? ' shifted' : ''}`} role="toolbar" aria-label="Vista del mapa">
        {result && mode === 'traffic' && <Segmented value={view} options={[['changes', 'Cambios'], ['baseline', 'Antes'], ['proposed', 'Después']]} onChange={setView} />}
        {!effects && mode === 'traffic' && <Segmented value={layer} options={layerOptions} onChange={setLayer} />}
        {hasBus && <Segmented value={mode} options={[['traffic', 'Tráfico'], ['bus', 'Buses']]} onChange={setMode} />}
      </div>}

      {presets.length > 0 && <nav className="scenarios" aria-label="Escenarios preparados">
        <div className="lbl"><i aria-hidden><Icon name="arrow" size={16} /></i><span><b>Escenarios listos</b><small>Elige uno: se simula y se compara con hoy</small></span></div>
        <div className="track" onWheel={(e) => { if (Math.abs(e.deltaY) > Math.abs(e.deltaX)) e.currentTarget.scrollLeft += e.deltaY }}>
          {presets.map((p) => <button key={p.id} disabled={busy} title={`${p.description ?? p.name}. Ejecuta la simulación.`} aria-pressed={result?.id === p.id} onClick={() => runPreset(p)}><Icon name={presetIcon(p.interventions[0]?.type)} size={15} />{p.name}</button>)}
        </div>
      </nav>}

      {/* Estado de la zona: siempre a la vista, antes y después de un cambio. */}
      <aside className={`panel status${result && !busy && tab === 'informe' ? ' wide' : ''}`} aria-label="Estado de la zona">
        <div className="sheet">
          {result && !busy && <nav className="tabs" role="tablist" aria-label="Secciones del resultado">{tabs.map(([k, l]) => <button key={k} role="tab" aria-selected={tab === k} onClick={() => setTab(k)}>{l}</button>)}</nav>}
          <div className="body">
          {busy ? <Loader progress={progress} step={step} /> : <>
            {!(result && tab === 'informe') && <header>
              <span>{result ? 'Con tu cambio' : 'Hoy'}</span>
              {score && <b className={`points ${tone}`} title="50 es neutro">{score.score}<small>/100</small></b>}
            </header>}
            {result && tab === 'resumen' && <section className={`verdict ${tone}`}><h2>{verdict}</h2><p className="lead">{conclusion(impacts)}</p></section>}
            {!result && !updating && stopped > 0 && <section className="lead-stat"><strong>{stopped}<small> %</small></strong><span>del viaje se pierde detenido</span><small>Promedio de la zona · {display(travel, 's').text} por viaje</small></section>}
            {result && tab === 'resumen' && tm && tm.delta !== 0 && <section className={`impact ${conflict ? 'mixed' : !tone || noisy ? 'flat' : tm.improved ? 'up' : 'down'}`}>
              {noisy ? <>
                <p><strong>{NOISE}</strong></p>
                <small>El promedio por viaje cambia {display(Math.abs(perTrip), 's').text}, dentro del margen de la simulación{perTripCi && ` (${perTripCi})`}. No lo tomes como ahorro ni como pérdida.</small>
              </> : conflict ? <>
                <p><strong>No concluyente</strong></p>
                <small>El promedio por viaje cambia {display(Math.abs(perTrip), 's').text}, pero las calles apuntan al lado contrario. No lo tomes como {tm.improved ? 'ahorro' : 'pérdida'}: revisa el aviso.</small>
              </> : <>
                <p><strong>{display(Math.abs(perTrip), 's').text}</strong> {tm.improved ? 'menos' : 'más'} por viaje</p>
                {perTripCi && <small>Cambio por viaje, {perTripCi}</small>}
                {trip ? <small>≈ {num(Math.abs(hours))} horas de viaje {hours >= 0 ? 'ahorradas' : 'perdidas'} entre los {num(trip.paired_trips, 0)} viajes comparados uno a uno</small> : done && <small>≈ {num(Math.abs(hours))} horas de viaje {tm.improved ? 'ahorradas' : 'perdidas'} entre los {num(done.baseline, 0)} viajes simulados · estimado</small>}
              </>}
              <div className="tally"><b className="good">{better} calles mejoran</b><b className="bad">{worse} empeoran</b></div>
            </section>}
            {result && tab === 'viajes' && (trip ? <Trips t={trip} /> : <p className="muted">Esta corrida no trae la comparación viaje a viaje.</p>)}
            {result && tab === 'calles' && <section className="streets">
              <div className="chips" role="group" aria-label="Filtrar calles">{([['all', `Todas (${impacts.length})`], ['improved', `Mejoran (${better})`], ['worsened', `Empeoran (${worse})`]] as const).map(([k, l]) => <button key={k} aria-pressed={streetFilter === k} onClick={() => setStreetFilter(k)}>{l}</button>)}</div>
              <small className="muted">{view === 'changes' ? 'El filtro también atenúa el resto en el mapa.' : 'Cambia a la vista «Cambios» para verlo en el mapa.'}</small>
              <Impacts impacts={shownImpacts} onSelect={select} limit={60} />
            </section>}
            {result && tab === 'informe' && <ReportTab key={result.id} scenarioId={result.id} zone={data.zone.name} period={isMock ? schedules.find(([v]) => v === result.period)![1] : 'Punta mañana'} title={result.title} measures={result.measures} verdict={verdict} tone={tone} conflict={conflict} conclusion={conclusion(impacts)} comparison={result.comparison}
              nearby={nearby.map((n) => `${n.name} (${n.kind.toLowerCase()}, a ${n.metres} m)`)} assumptions={zone?.assumptions ?? []} demand={zone?.demand_profile ?? ''} warnings={warnings} onPrint={() => setReport(true)} />}
            {result && tab === 'resumen' && nearby.length > 0 && <p className="near"><Icon name="pin" size={14} /><span><b>Cerca del cambio:</b> {nearby.map((n) => `${n.name} (${n.kind.toLowerCase()}, a ${n.metres} m)`).join(' · ')}</span></p>}
            {!at('resumen') ? null : updating && !result ? <div className="skeleton" /> : !result && !todayMetrics.length ? <p>Las cifras de la zona aparecen al probar un cambio.</p> : <dl className="figures">
              {result ? metrics.slice(0, 3).map((m) => <div key={m.key}>
                <dt>{m.label}</dt>
                <dd><strong><CountUp value={display(m.proposed, m.unit).value} /></strong> <small>{display(m.proposed, m.unit).unit}</small></dd>
                <dd className={`was ${toneOf(m)}`}>antes {display(m.baseline, m.unit).text}{isNoise(m.significant) ? ' · dentro del ruido' : m.delta_pct != null && m.delta !== 0 && ` · ${m.delta_pct > 0 ? '+' : ''}${m.delta_pct.toLocaleString('es-CL')}%`}</dd>
              </div>) : todayMetrics.slice(0, 3).map((m) => <div key={m.key}>
                <dt>{m.label}</dt>
                <dd><strong><CountUp value={display(m.value, m.unit).value} /></strong> <small>{display(m.value, m.unit).unit}</small></dd>
                              </div>)}
            </dl>}
            {result && tab === 'resumen' && <Method method={result.comparison.method} />}
            {at('resumen') && warnings.length > 0 && <details className="caveat" open={!result || conflict}><summary>Antes de concluir · {warnings.length} {warnings.length === 1 ? 'aviso' : 'avisos'}</summary>{warnings.map((w) => <p key={w}>{w}</p>)}</details>}
            {!result && worst && !updating && <div className="crit"><small>Calles críticas · toca una para ver el detalle</small>
              {[worst, ...ranking.filter((e) => e !== worst)].slice(0, 3).map((e, k) => <button key={e.edge_id} style={{ ['--sev' as string]: levelOf(e.congestion).color }} onClick={() => select(e.edge_id)}>
                <i>{k + 1}</i><span>{nameOf(e.edge_id)}<small>{num(e.mean_speed_kmh)} km/h · congestión {Math.round(e.congestion * 100)}%</small></span><Icon name="arrow" size={16} />
              </button>)}
            </div>}
            {result && tab === 'resumen' && <>
              {tone !== 'up' && <button className="suggest" onClick={suggest}><Icon name="light" size={20} /><span>Probar otra alternativa<small>Sugerencia por reglas</small></span></button>}
              {rivals.length > 1 && <details open><summary>Comparar alternativas</summary><Compare items={rivals} shown={result.id} onPick={setShown} /></details>}
              <details><summary>Todos los indicadores</summary><Results metrics={metrics} /></details>
              {score && score.rationale.length > 0 && <details><summary>Por qué este puntaje</summary><p>Riesgo {levelName[score.risk]} · Complejidad {levelName[score.complexity]}</p><ul className="why">{score.rationale.map((r) => <li key={r}>{r}</li>)}</ul></details>}
            </>}
            {error && !editing && <p role="alert" className="error">{error}</p>}
            {at('resumen') && <details>
              <summary>Origen de los datos y límites</summary>
              <p>Exploración preliminar: modelo no calibrado; no reemplaza un estudio ni un IMIV.</p>
              <p>La barra de órdenes interpreta las instrucciones por reglas; las preguntas las responde el asistente (IA si el servidor la tiene conectada, y si no, un resumen por reglas).</p>
              {zone?.assumptions && zone.assumptions.length > 0 && <><b className="sub">Supuestos de la zona (los entrega el backend)</b><ul className="why">{zone.assumptions.map((a) => <li key={a}>{a}</li>)}</ul></>}
              {sectra && <p>{sectra}</p>}
              <p>Pistas, límite de velocidad, apta para bus y ciclo de semáforo: los entrega el modelo de la zona, no son mediciones. Entorno (colegios, metro, ciclovías, paraderos): OpenStreetMap, puede estar incompleto.</p>
              <p>Buses: {buses.source}. Calles: OpenStreetMap. Mapa base: OpenFreeMap, © OpenMapTiles, datos de OpenStreetMap. Semáforo J001311: listado UOCT (2023).</p>
              <p>{isMock ? 'Cifras, fases, pistas y velocidades: supuestas.' : `Cifras del backend de simulación. Demanda: ${zone?.demand_profile}.`}</p>
            </details>}
          </>}
        </div>
        {result && !busy && <div className="foot">
          <div className={`actions${tab === 'informe' ? ' two' : ''}`}><button className="secondary" onClick={adjust}>Ajustar</button><button className="secondary" onClick={restart}>Nueva</button>{tab !== 'informe' && <button className="primary" onClick={() => setTab('informe')}>Informe</button>}</div>
        </div>}
        </div>
      </aside>

      {/* Editor: aparece solo al tocar algo en el mapa o cuando hay cambios pendientes. */}
      <AnimatePresence>{editing && <motion.aside key="edit" className="panel edit" aria-label="Tus cambios" initial={{ opacity: 0, x: -24 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -24 }}>
        <div className="sheet">
          <div className="body">
            <header>
              <h2>{feature ? feature.properties.name ?? feature.properties.id : 'Tu propuesta'}</h2>
              <button className="icon" aria-label="Cerrar editor" onClick={restart}><Icon name="close" /></button>
            </header>
            {feature && <>
              {feature.properties.kind === 'edge' && <p className="fact"><Icon name="road" size={20} /><span><b>{String(feature.properties.lanes)} {feature.properties.lanes === 1 ? 'pista' : 'pistas'} · límite {String(feature.properties.speed_kmh)} km/h</b><small>{feature.properties.allows_bus_lane ? 'Admite pista exclusiva de bus' : 'No admite pista exclusiva de bus'} · datos del modelo</small></span></p>}
              {feature.properties.kind === 'traffic_light' && feature.properties.cycle_seconds != null && <p className="fact"><Icon name="traffic" size={20} /><span><b>Ciclo de {String(feature.properties.cycle_seconds)} s</b><small>Valor del modelo, no medido en terreno</small></span></p>}
              {nearby.length > 0 && <p className="fact warn"><Icon name="pin" size={20} /><span><b>Cerca del cambio</b><small>{nearby.map((n) => `${n.name} (${n.kind.toLowerCase()}, a ${n.metres} m)`).join(' · ')}</small></span></p>}
              {bus && <p className="fact"><Icon name="bus" size={20} /><span><b>{bus.busesPerHour} buses/h</b> en {bus.routes.length} recorridos<small>GTFS DTPM, programado</small></span></p>}
              <Presets key={selected} zoneId={zoneId} feature={feature} onAdd={(m) => { addAll(m); setType(null) }} />
              <h2>Ajustar a medida</h2>
              <div className="options">{options.map((c, i) => <motion.div key={c.type} initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: .08 + i * .07, type: 'spring', stiffness: 320, damping: 24 }}><SpotlightCard theme="light" spotlightColor="#1668ff" intensity={0.5} borderGlow={0.9} className={c.type === type ? 'option open' : 'option'}>
                <button aria-expanded={c.type === type} onClick={() => setType(c.type === type ? null : c.type)}><i><Icon name={kinds[c.type] ?? 'road'} size={22} /></i><span>{c.label}<small>{c.description}</small></span></button>
                <AnimatePresence initial={false}>{c.type === type && <motion.div className="reveal" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ type: 'spring', stiffness: 300, damping: 30 }}><div className="form"><Editor key={`${type}-${selected}`} current={changes.find((x) => x.value.type === 'TRAFFIC_LIGHT_TIMING' && x.value.params.tls_id === selected)?.value} zoneId={zoneId} type={c.type} feature={feature} onAdd={add} /></div></motion.div>}</AnimatePresence>
              </SpotlightCard></motion.div>)}</div>
              {light && feature.properties.kind === 'edge' && <button className="link" onClick={() => select(light.properties.id)}>O ajustar el semáforo del cruce</button>}
            </>}
            {changes.length > 0 && <div className="block">
              <h2>Tus cambios ({changes.length})</h2>
              <AnimatePresence mode="popLayout">{changes.map((c) => <motion.div layout className="change" key={c.key} initial={{ opacity: 0, scale: .8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, x: 60 }} transition={{ type: 'spring', stiffness: 400, damping: 26 }}><Icon name={kinds[c.value.type]} size={18} /><span>{c.label}</span><button className="icon" aria-label={`Quitar ${c.label}`} onClick={() => edit(changes.filter((x) => x.key !== c.key))}><Icon name="close" /></button></motion.div>)}</AnimatePresence>
              <p className="muted">Puedes sumar otra: toca otra calle en el mapa.</p>
            </div>}
            {error && <p role="alert" className="error">{error}</p>}
          </div>
          <div className="foot"><button className="primary" disabled={!changes.length} onClick={run}>{changes.length ? `Simular (${changes.length})` : 'Elige una medida'}<Icon name="arrow" /></button></div>
        </div>
      </motion.aside>}</AnimatePresence>

      <AnimatePresence>{report && result && <Report zone={data.zone.name} period={isMock ? schedules.find(([v]) => v === result.period)![1] : 'Punta mañana'} title={result.title} conclusion={conclusion(impacts)} comparison={result.comparison}
        note={isMock ? 'Cifras ficticias de demostración.' : `Cifras del backend de simulación (puede ser un motor simulado). Demanda: ${zone?.demand_profile}. ${sectra} ${warnings.join(' ')}`} onClose={() => setReport(false)} />}</AnimatePresence>

      <CommandBar examples={!editing && !result && !presets.length ? examplesFor(data) : []} busy={busy} error={askError || (understood && !busy && !result ? error : '')} understood={busy || !result ? understood : null}
        conclusion={null} onAsk={ask} onType={() => setAskError('')} onClose={() => { setUnderstood(null); setAskError('') }}
        assistant={assistant} minimized={aMin} onMinimize={minimize} onOpenAssistant={() => setAMin(false)} onCloseAssistant={() => { setAssistant(null); setAMin(false) }} canTry={(id) => presets.some((p) => p.id === id)} onTry={tryScenario} nameOf={nameOf} onPickEdge={select}
        onReport={() => { if (result) setTab('informe') }} onSuggest={tone !== 'up' ? suggest : null} />

      <div className="legend">{mode === 'bus' ? <span>Grosor = buses por hora · GTFS DTPM</span> : effects ? <><span><i style={{ background: '#22d39a' }} />Mejora</span><span><i style={{ background: '#ff4d6a' }} />Empeora</span><span><i style={{ background: '#8fa3cf' }} />Sin cambio relevante</span></> : (legendOf(layer) ?? levels.map((l) => ({ label: l.label, color: l.color }))).map((l) => <span key={l.label}><i style={{ background: l.color }} />{l.label}</span>)}
        {context.map((id) => { const g = groups.find((x) => x.id === id)!; return <span key={id}><i style={{ background: g.color }} />{g.short}</span> })}</div>
      <Surroundings active={context} onChange={setContext} shifted={editing} />
    </>}
  </main></MotionConfig>
}
