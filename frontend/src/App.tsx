import { useEffect, useState } from 'react'
import { AnimatePresence, MotionConfig, motion } from 'motion/react'
import Stepper, { Step } from './components/reactbits/Stepper'
import { api, isMock, waitRun, type Comparison, type EdgeMetrics, type Intervention, type InterventionType, type MapResponse, type Scenario, type Schedule, type Zone } from './api'
import { TrafficMap, type MapMode } from './map/TrafficMap'
import { CountUp } from './components/CountUp'
import { Compare, Impacts, Results, Segmented, schedules } from './components/ui'
import { Editor } from './components/Editor'
import { Presets, type Measure } from './components/Presets'
import { examplesFor, interpret, shortName } from './ask'
import { conclusion } from './conclusion'
import { greens, phaseName } from './components/phases'
import { ZoneCards } from './components/ZoneCards'
import { Report } from './components/Report'
import { CommandBar } from './components/CommandBar'
import { LIGHT, setAnchor } from './map/geometry'
import { buses } from './data/buses'
import { Icon } from './components/Icon'
import { Logo } from './components/Logo'
import { Loader } from './components/Loader'
import SpotlightCard from './components/reactbits/SpotlightCard'
import type { IconName } from './components/icons'
import { levels, levelOf } from './levels'

type Change = { key: string; label: string; value: Intervention }
type Result = { id: string; title: string; period: Schedule; comparison: Comparison; proposed: EdgeMetrics[]; baseline: EdgeMetrics[] }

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
  const [understood, setUnderstood] = useState<string | null>(null)
  const [askError, setAskError] = useState('')
  const [mode, setMode] = useState<MapMode>('traffic')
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
    ready.then(() => api.startRun(zone.baseline_scenario_id)).then((r) => waitRun(r.id, () => {})).then((r) => api.getEdges(r.id))
      .then((e) => { if (live) { setToday(e); setUpdating(false) } }, (e: Error) => { setError(e.message); setUpdating(false) })
    return () => { live = false }
  }, [schedule, zone])

  const busy = progress !== null
  const result = history.find((h) => h.id === shown) ?? null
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
      setHistory((h) => [{ id: sc.id, title, period: schedule, comparison, proposed, baseline }, ...h].slice(0, 3))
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

  async function ask(text: string) {
    if (!text.trim() || !data || busy) return
    setAskError(''); setUnderstood(null); setReport(false)
    try {
      const m = await interpret(text, data, zoneId)
      const next = [{ key: crypto.randomUUID(), ...m }]
      setUnderstood(m.label); setChanges(next)
      await simulate(next, m.label)
    } catch (e) { setAskError((e as Error).message) }
  }

  if (!data) return <main className="center">{error ? <p role="alert">{error}</p> : <div className="loading"><Logo size={48} /><p>Cargando mapa…</p></div>}</main>
  const feature = data.features.find((f) => f.properties.id === selected)
  // Datos de bus del GTFS: calzan con los ids de calle de la demo, no con los de otro backend.
  const bus = selected ? buses.streets[selected]?.[schedule] : undefined
  const options = catalog.filter((c) => c.target_kind === feature?.properties.kind && (c.type !== 'BUS_LANE' || feature?.properties.allows_bus_lane))
  const edges = (result ? (view === 'baseline' ? result.baseline : result.proposed) : today)
  // Un semáforo se abre directo en edición.
  const select = (id: string) => { if (!busy) { setSelected(id); setUnderstood(null); setAskError(''); setType(data.features.find((f) => f.properties.id === id)?.properties.kind === 'traffic_light' ? 'TRAFFIC_LIGHT_TIMING' : null); setShown(null); setError(''); setIntro(false) } }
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
  const score = result?.comparison.impact_score
  const impacts = result?.comparison.edge_impacts ?? []
  const tone = !score || (score.score >= 48 && score.score <= 52) ? '' : score.score > 52 ? 'up' : 'down'
  const verdict = tone === 'up' ? 'Mejora la zona' : tone === 'down' ? 'Empeora la zona' : 'Sin cambio relevante'
  const levelName = { low: 'bajo', medium: 'medio', high: 'alto' }

  const rivals = result ? history.filter((h) => h.period === result.period) : []
  const effects = result && view === 'changes' && mode === 'traffic' ? Object.fromEntries(impacts.map((e) => [e.edge_id, e.effect])) : null
  // La licencia de estos datos exige citar la fuente (ver simulation-api/README.md).
  const sectra = !isMock && zoneId === 'providencia-oriente' ? 'Demanda de autos repartida según flujos SECTRA, publicados por el Observatorio de Ciudades UC (CC BY-NC 4.0, uso no comercial). Es una estimación, no conteos observados.' : ''
  const hasBus = data.features.some((f) => buses.streets[f.properties.id])

  const stage = result ? 2 : busy || feature || changes.length ? 1 : 0
  const restart = () => { edit([]); setSelected(null); setType(null); setError('') }
  // Ajustar vuelve a las opciones de la calle ya intervenida, sin perder la propuesta.
  const adjust = () => {
    const v = changes[0]?.value
    setShown(null); setType(null)
    setSelected(!v ? null : v.type === 'SPEED_LIMIT' ? v.params.edge_ids[0] : v.type === 'TRAFFIC_LIGHT_TIMING' ? v.params.tls_id : v.params.edge_id)
  }
  const changeZone = (id: string) => { if (id === zoneId) return; restart(); setHistory([]); setToday([]); setMode('traffic'); setData(null); setZoneId(id) }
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
    <TrafficMap key={data.zone.id} data={data} edges={edges} selected={selected} onSelect={select} intro={intro} labels={labels}
      focus={result ? labels : null} aside={report && !!result}
      intervened={changes.flatMap(({ value }) => value.type === 'SPEED_LIMIT' ? value.params.edge_ids : value.type === 'TRAFFIC_LIGHT_TIMING' ? [value.params.tls_id] : [value.params.edge_id])}
      mode={mode} before={result && view !== 'baseline' ? result.baseline : none} effects={effects}
      busFlow={Object.fromEntries(Object.entries(buses.streets).map(([id, p]) => [id, p[schedule].busesPerHour]))} />

    <AnimatePresence>{intro && <motion.div key="welcome" className="welcome" exit={{ opacity: 0, transition: { duration: .45, delay: .1 } }}>
      <motion.div className="tilt" initial={{ opacity: 0, y: 40 }} animate={{ opacity: 1, y: 0 }} exit={{ opacity: 0, y: -30 }} transition={{ type: 'spring', stiffness: 220, damping: 22 }}>
        <div className="hero">
        <Logo size={64} />
        {zones.length < 2 && <span className="eyebrow"><Icon name="pin" size={14} />{data.zone.name}</span>}
        <h1>Prueba un cambio en la calle antes de hacerlo</h1>
        <p>Mira dónde está el problema, elige una medida y compara el resultado.</p>
        <ol className="journey"><li aria-current="step"><i>1</i>Problema</li><li><i>2</i>Medida</li><li><i>3</i>Resultado</li></ol>
        {zones.length > 1 ? <ZoneCards zones={zones} onPick={(id) => { setIntro(false); changeZone(id) }} />
          : <button className="primary" autoFocus onClick={() => setIntro(false)}>Comenzar<Icon name="arrow" /></button>}
        {isMock && <small>Versión de demostración: las cifras de tráfico son ficticias.</small>}
      </div></motion.div>
    </motion.div>}</AnimatePresence>
    {!intro && <>
      <header className="topbar">
        <Logo />
        <span className="pill"><Icon name="pin" />{zones.length > 1 ? <select aria-label="Zona" value={zoneId} disabled={busy} onChange={(e) => { setReport(false); changeZone(e.target.value) }}>{zones.map((z) => <option key={z.id} value={z.id}>{z.name}</option>)}</select> : data.zone.name}</span>
        <label className="pill"><Icon name="clock" />
          <select hidden={!isMock} aria-label="Periodo" value={schedule} disabled={busy || !isMock} onChange={(e) => { setSchedule(e.target.value as Schedule); setShown(null); setSelected(null); setType(null) }}>{schedules.map(([v, l]) => <option key={v} value={v}>{l}</option>)}</select>{!isMock && zone?.demand_profile.split(' (')[0]}
        </label>
        {isMock && <b className="badge">Datos ficticios</b>}
      </header>
      {hasBus && <div className="layers"><Segmented value={mode} options={[['traffic', 'Tráfico'], ['bus', 'Buses']]} onChange={setMode} /></div>}

      <aside className="panel">
        <Stepper data-stacked="" className="wizard" theme="light" accentColor="#1668ff" frame={false} width="100%" showFooter={false} linear
          step={stage + 1} disableStepIndicators={busy} onStepChange={(n) => { if (n === 1) restart(); else if (n === 2) adjust() }}>
          <Step title="Problema" /><Step title="Medida" /><Step title="Resultado" />
        </Stepper>

        <div className="sheet">
        <AnimatePresence mode="wait" initial={false}>
        <motion.div className="body" key={busy ? 'busy' : `${stage}${selected}${result?.id}`}
          initial={{ opacity: 0, x: 36 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: -36, transition: { duration: .16 } }} transition={{ type: 'spring', stiffness: 320, damping: 30 }}>
          {stage === 0 && <>
            {worst && !updating ? <section className="spot" style={{ ['--sev' as string]: levelOf(worst.congestion).color }}>
              <span>Lo más urgente en {isMock ? schedules.find(([v]) => v === schedule)?.[1].toLowerCase() : 'punta mañana'}</span>
              <h2>{nameOf(worst.edge_id)}</h2>
              <p className="big"><strong><CountUp value={worst.mean_speed_kmh} /></strong> km/h de velocidad media</p>
              <div className="meter"><i style={{ width: `${worst.congestion * 100}%` }} /></div>
              <p>Congestión {Math.round(worst.congestion * 100)}% · espera {worst.waiting_time_s.toLocaleString('es-CL')} s</p>
              <button className="primary" onClick={() => select(worst.edge_id)}>Ver qué puedo cambiar<Icon name="arrow" /></button>
            </section> : <div className="skeleton" />}
            {presets.length > 0 && <div className="block">
              <h2>Escenarios preparados</h2>
              {presets.map((p) => <button key={p.id} className="street preset" onClick={() => runPreset(p)}>
                <span>{p.name}<small>{p.description}</small></span><Icon name="arrow" />
              </button>)}
            </div>}
            <details>
              <summary>Ver otras calles</summary>
              {ranking.slice(0, 6).map((e) => <button key={e.edge_id} className="street" onClick={() => select(e.edge_id)}>
                <span>{nameOf(e.edge_id)}<small>{e.mean_speed_kmh} km/h</small></span>
                <b style={{ background: levelOf(e.congestion).color }}>{Math.round(e.congestion * 100)}%</b>
              </button>)}
              {light && <button className="street" onClick={() => select(light.properties.id)}><span>Semáforo<small>{light.properties.name} · Ciclo {light.properties.cycle_seconds} s</small></span><Icon name="light" size={20} /></button>}
            </details>
          </>}

          {stage === 1 && !busy && <>
            <button className="back" onClick={restart}>← Volver al problema</button>
            {feature ? <>
              <div className="block">
                <h2 className="title">¿Qué quieres probar en {feature.properties.name ?? feature.properties.id}?</h2>
                {bus && <p className="fact"><Icon name="bus" size={20} /><span><b>{bus.busesPerHour} buses/h</b> en {bus.routes.length} recorridos<small>GTFS DTPM, programado</small></span></p>}
              </div>
              <Presets key={selected} zoneId={zoneId} feature={feature} onAdd={(m) => { addAll(m); setType(null) }} />
              <h2>Ajustar a medida</h2>
              <div className="options">{options.map((c, i) => <motion.div key={c.type} initial={{ opacity: 0, y: 14 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: .08 + i * .07, type: 'spring', stiffness: 320, damping: 24 }}><SpotlightCard theme="light" spotlightColor="#1668ff" intensity={0.5} borderGlow={0.9} className={c.type === type ? 'option open' : 'option'}>
                <button aria-expanded={c.type === type} onClick={() => setType(c.type === type ? null : c.type)}><i><Icon name={kinds[c.type] ?? 'road'} size={22} /></i><span>{c.label}<small>{c.description}</small></span></button>
                <AnimatePresence initial={false}>{c.type === type && <motion.div className="reveal" initial={{ height: 0, opacity: 0 }} animate={{ height: 'auto', opacity: 1 }} exit={{ height: 0, opacity: 0 }} transition={{ type: 'spring', stiffness: 300, damping: 30 }}><div className="form"><Editor key={`${type}-${selected}`} current={changes.find((x) => x.value.type === 'TRAFFIC_LIGHT_TIMING' && x.value.params.tls_id === selected)?.value} zoneId={zoneId} type={c.type} feature={feature} onAdd={add} /></div></motion.div>}</AnimatePresence>
              </SpotlightCard></motion.div>)}</div>
              {light && feature.properties.kind === 'edge' && <button className="link" onClick={() => select(light.properties.id)}>O ajustar el semáforo del cruce</button>}
            </> : <p className="title">Tu propuesta está lista</p>}
            {changes.length > 0 && <div className="block">
              <h2>Tu propuesta</h2>
              <AnimatePresence mode="popLayout">{changes.map((c) => <motion.div layout className="change" key={c.key} initial={{ opacity: 0, scale: .8 }} animate={{ opacity: 1, scale: 1 }} exit={{ opacity: 0, x: 60 }} transition={{ type: 'spring', stiffness: 400, damping: 26 }}><Icon name={kinds[c.value.type]} size={18} /><span>{c.label}</span><button className="icon" aria-label={`Quitar ${c.label}`} onClick={() => edit(changes.filter((x) => x.key !== c.key))}><Icon name="close" /></button></motion.div>)}</AnimatePresence>
              <p className="muted">Puedes sumar otra: toca otra calle en el mapa.</p>
            </div>}
            {error && <p role="alert" className="error">{error}</p>}
          </>}

          {busy && <Loader progress={progress} step={step} />}

          {result && <>
            <section className={`verdict ${tone}`}>
              <h2>{verdict}</h2>
              {result.title !== understood && <p className="lead">{conclusion(impacts)}</p>}
              <p>{result.title}</p>
            </section>
            {score && <div className={`score ${tone}`}>
              <strong><CountUp value={score.score} /><small>/100</small></strong>
              <span>Puntaje de impacto<small>50 es neutro · Riesgo {levelName[score.risk]} · Complejidad {levelName[score.complexity]}</small></span>
            </div>}
            {tone !== 'up' && <button className="suggest" onClick={suggest}><Icon name="light" size={20} /><span>Probar otra alternativa<small>Sugerencia por reglas, comparada con esta</small></span></button>}
            {error && <p role="alert" className="error">{error}</p>}
            {rivals.length > 1 && <div className="block"><h2>Comparar alternativas</h2><Compare items={rivals} shown={result.id} onPick={setShown} /></div>}
            <div className="kpi-cards">{metrics.slice(0, 1).map((m) => <article key={m.key}>
              <span>{m.label}</span>
              <strong><CountUp value={m.proposed} /> <small>{m.unit}</small></strong>
              <em className={m.delta === 0 ? '' : m.improved ? 'good' : 'bad'}>{m.delta_pct == null ? '—' : `${m.delta_pct > 0 ? '▲ +' : m.delta_pct < 0 ? '▼ ' : ''}${m.delta_pct.toLocaleString('es-CL')}%`}</em>
              <s>antes {m.baseline.toLocaleString('es-CL')} {m.unit}</s>
            </article>)}</div>
            <div className="block"><h2>Ver en el mapa</h2><Segmented value={view} options={[['changes', 'Qué cambia'], ['baseline', 'Antes'], ['proposed', 'Después']]} onChange={setView} /></div>
            <details><summary>Todos los indicadores</summary><Results metrics={metrics} /></details>
            {score && score.rationale.length > 0 && <details><summary>Por qué este puntaje</summary><ul className="why">{score.rationale.map((r) => <li key={r}>{r}</li>)}</ul></details>}
            <details><summary>Calles afectadas ({impacts.length})</summary><Impacts impacts={impacts} onSelect={select} /></details>
          </>}

          {stage < 2 && !busy && <details>
            <summary>Origen de los datos y límites</summary>
            <p>Exploración preliminar: modelo no calibrado; no reemplaza un estudio ni un IMIV.</p>
            <p>La pregunta se interpreta por reglas (IA aún no conectada).</p>
            {sectra && <p>{sectra}</p>}
            <p>Buses: {buses.source}. Calles: OpenStreetMap. Semáforo J001311: listado UOCT (2023).</p>
            <p>{isMock ? 'Cifras, fases, pistas y velocidades: supuestas.' : `Cifras del backend de simulación. Demanda: ${zone?.demand_profile}.`}</p>
          </details>}
        </motion.div>
        </AnimatePresence>

        {stage === 1 && !busy && <div className="foot"><button className="primary" disabled={!changes.length} onClick={run}>{changes.length ? `Simular propuesta (${changes.length})` : 'Elige una medida'}<Icon name="arrow" /></button></div>}
        {result && <div className="foot three"><button onClick={adjust}>Ajustar</button><button onClick={restart}>Nueva</button><button className="primary" onClick={() => setReport(true)}>Ver informe<Icon name="arrow" /></button></div>}
        </div>
      </aside>

      <AnimatePresence>{report && result && <Report zone={data.zone.name} period={isMock ? schedules.find(([v]) => v === result.period)![1] : 'Punta mañana'} title={result.title} conclusion={conclusion(impacts)} comparison={result.comparison}
        note={isMock ? 'Cifras ficticias de demostración.' : `Cifras del backend de simulación (puede ser un motor simulado). Demanda: ${zone?.demand_profile}. ${sectra}`} onClose={() => setReport(false)} />}</AnimatePresence>

      <CommandBar examples={stage === 0 ? examplesFor(data) : []} busy={busy} error={askError || (understood && !busy && !result ? error : '')} understood={understood}
        conclusion={result && result.title === understood ? conclusion(impacts) : null} onAsk={ask} onType={() => setAskError('')} onClose={() => { setUnderstood(null); setAskError('') }}
        onReport={() => setReport(true)} onSuggest={tone !== 'up' ? suggest : null} />

      <div className="legend">{mode === 'bus' ? <span>Grosor = buses por hora · GTFS DTPM</span> : effects ? <><span><i style={{ background: '#22d39a' }} />Mejora</span><span><i style={{ background: '#ff4d6a' }} />Empeora</span><span><i style={{ background: '#8fa3cf' }} />Sin cambio relevante</span></> : levels.map((l) => <span key={l.label}><i style={{ background: l.color }} />{l.label}</span>)}</div>
    </>}
  </main></MotionConfig>
}
