import { useEffect, useState } from 'react'
import { greens, phaseName } from './phases'
import { Select } from './Dropdown'
import { api, type Intervention, type InterventionType, type MapResponse, type TrafficLight } from '../api'

type Feature = MapResponse['features'][number]
type OnAdd = (i: Intervention, label: string) => void

/** Parámetros de la intervención elegida sobre el elemento elegido. */
export function Editor({ zoneId, type, feature, current, onAdd }: { current?: Intervention; zoneId: string; type: InterventionType['type']; feature: Feature; onAdd: OnAdd }) {
  const p = feature.properties
  const name = p.name ?? p.id
  const [lane, setLane] = useState(0)
  const [speed, setSpeed] = useState(30)
  if (type === 'TRAFFIC_LIGHT_TIMING') return <LightEditor zoneId={zoneId} id={p.id} current={current} onAdd={onAdd} />
  if (type === 'SPEED_LIMIT') return <>
    <label>Nueva velocidad máxima (km/h){p.speed_kmh ? <span className="muted">Hoy: {p.speed_kmh} km/h</span> : null}
      <input type="number" min={10} max={120} step={5} value={speed} onChange={(e) => setSpeed(+e.target.value)} />
    </label>
    <button className="add" disabled={speed < 10 || speed > 120} onClick={() => onAdd({ type, params: { edge_ids: [p.id], speed_kmh: speed } }, `${speed} km/h · ${name}`)}>Agregar al escenario</button>
  </>
  if (type === 'BUS_LANE' && !p.allows_bus_lane) return <p className="muted">Esta calle no admite pista bus.</p>
  const label = type === 'BUS_LANE' ? 'Pista solo bus' : 'Cerrar pista'
  return <>
    <div className="field"><span>¿Qué pista?</span>
      <Select label="Pista" align="start" className="wide" value={String(lane)} onChange={(v) => setLane(+v)} options={Array.from({ length: p.lanes ?? 1 }, (_, i) => ({ value: String(i), label: `Pista ${i + 1}${i === 0 ? ' (derecha)' : ''}` }))} />
    </div>
    <button className="add" onClick={() => onAdd({ type, params: { edge_id: p.id, lane_index: lane } }, `${label} ${lane + 1} · ${name}`)}>Agregar al escenario</button>
  </>
}

function LightEditor({ zoneId, id, current, onAdd }: { zoneId: string; id: string; current?: Intervention; onAdd: OnAdd }) {
  const [light, setLight] = useState<TrafficLight | null>(null)
  const [error, setError] = useState('')
  // Si ya hay un cambio para este semáforo, se parte de esos valores.
  const [edited, setEdited] = useState<Record<number, number>>(() => current?.type === 'TRAFFIC_LIGHT_TIMING' ? Object.fromEntries(current.params.phase_durations.map((d) => [d.index, d.duration_s])) : {})
  useEffect(() => { api.getTrafficLight(zoneId, id).then(setLight, (e: Error) => setError(e.message)) }, [zoneId, id])
  if (error) return <p role="alert" className="error">{error}</p>
  if (!light) return <p className="muted">Cargando fases…</p>
  const changes = Object.entries(edited).map(([i, d]) => ({ index: +i, duration_s: d })).filter((c) => c.duration_s !== light.phases.find((f) => f.index === c.index)?.duration_s)
  const cycle = light.phases.reduce((s, f) => s + (edited[f.index] ?? f.duration_s), 0)
  return <>
    {greens(light).map((f) => <label key={f.index} className="slider">
      <span><b>Verde {phaseName(f)}</b><output>{edited[f.index] ?? f.duration_s} s</output></span>
      <input type="range" min={5} max={Math.max(90, f.duration_s + 30)} value={edited[f.index] ?? f.duration_s} onChange={(e) => setEdited({ ...edited, [f.index]: +e.target.value })} />
    </label>)}
    <p className="muted">Ciclo completo: {light.cycle_seconds} s → <b>{cycle} s</b></p>
    <button className="add" disabled={!changes.length} onClick={() => onAdd({ type: 'TRAFFIC_LIGHT_TIMING', params: { tls_id: id, phase_durations: changes } }, `Ciclo ${cycle} s · ${light.name ?? id}`)}>{!changes.length ? 'Mueve un control' : current ? 'Actualizar cambio' : 'Agregar al escenario'}</button>
  </>
}
