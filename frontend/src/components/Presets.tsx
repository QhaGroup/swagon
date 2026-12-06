import { useEffect, useState } from 'react'
import { motion } from 'motion/react'
import { api, type Intervention, type MapResponse, type TrafficLight } from '../api'
import { Icon } from './Icon'
import type { IconName } from './icons'
import { greens, phaseName } from './phases'

export type Measure = { label: string; value: Intervention }
type Preset = { icon: IconName; title: string; hint: string; measures: Measure[] }
type Props = { zoneId: string; feature: MapResponse['features'][number]; onAdd: (measures: Measure[]) => void }

/** Propuestas listas para un toque, armadas con los tipos del contrato. */
export function Presets({ zoneId, feature, onAdd }: Props) {
  const p = feature.properties
  const isLight = p.kind === 'traffic_light'
  const [light, setLight] = useState<TrafficLight | null>(null)
  const [all, setAll] = useState(false)
  useEffect(() => { if (isLight) api.getTrafficLight(zoneId, p.id).then(setLight, () => setLight(null)) }, [zoneId, p.id, isLight])

  const name = p.name ?? p.id
  const presets: Preset[] = []
  if (isLight) {
    const phases = light ? greens(light) : []
    const timing = (title: string, changes: [number, number][]): Measure => ({ label: `${title} · ${name}`, value: { type: 'TRAFFIC_LIGHT_TIMING', params: { tls_id: p.id, phase_durations: changes.map(([index, duration_s]) => ({ index, duration_s: Math.max(3, Math.min(180, duration_s)) })) } } })
    for (const f of phases.slice(0, 2)) {
      const title = `+10 s a ${phaseName(f)}`
      presets.push({ icon: 'light', title, hint: `${f.duration_s} → ${f.duration_s + 10} s de verde`, measures: [timing(title, [[f.index, f.duration_s + 10]])] })
    }
    if (phases.length) {
      presets.push({ icon: 'clock', title: 'Ciclo más corto', hint: 'Cada verde 8 s menos', measures: [timing('Ciclo corto', phases.map((f) => [f.index, f.duration_s - 8]))] })
      presets.push({ icon: 'clock', title: 'Ciclo más largo', hint: 'Cada verde 10 s más', measures: [timing('Ciclo largo', phases.map((f) => [f.index, f.duration_s + 10]))] })
    }
  } else {
    const speed = (v: number): Measure => ({ label: `${v} km/h · ${name}`, value: { type: 'SPEED_LIMIT', params: { edge_ids: [p.id], speed_kmh: v } } })
    const bus: Measure = { label: `Pista solo bus · ${name}`, value: { type: 'BUS_LANE', params: { edge_id: p.id, lane_index: 0 } } }
    const close: Measure = { label: `Cerrar pista derecha · ${name}`, value: { type: 'LANE_CLOSURE', params: { edge_id: p.id, lane_index: 0 } } }
    if (p.allows_bus_lane) presets.push({ icon: 'bus', title: 'Pista solo bus', hint: 'Pista derecha', measures: [bus] })
    presets.push({ icon: 'road', title: 'Cerrar una pista', hint: 'Por obras', measures: [close] })
    presets.push({ icon: 'traffic', title: 'Calmar a 30 km/h', hint: 'Zona 30', measures: [speed(30)] })
    presets.push({ icon: 'traffic', title: 'Bajar a 40 km/h', hint: 'Reducción moderada', measures: [speed(40)] })
    if (p.allows_bus_lane) presets.push({ icon: 'bus', title: 'Bus + 30 km/h', hint: 'Dos medidas juntas', measures: [bus, speed(30)] })
    presets.push({ icon: 'road', title: 'Cierre + 30 km/h', hint: 'Obras con velocidad baja', measures: [close, speed(30)] })
  }

  if (isLight && !light) return <p className="muted">Cargando semáforo…</p>
  return <><div className="presets">{presets.slice(0, all ? presets.length : 3).map((x, i) => <motion.button key={x.title} initial={{ opacity: 0, y: 12 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * .05, type: 'spring', stiffness: 340, damping: 24 }} onClick={() => onAdd(x.measures)}>
    <i><Icon name={x.icon} size={20} /></i><b>{x.title}</b><small>{x.hint}</small>
  </motion.button>)}</div>
    {presets.length > 3 && <button className="link" aria-expanded={all} onClick={() => setAll(!all)}>{all ? 'Ver menos' : `Ver ${presets.length - 3} más`}</button>}
  </>
}
