import { useEffect, useState } from 'react'
import { motion } from 'motion/react'
import { api, waitRun, type Zone } from '../api'
import { levelOf } from '../levels'
import { Icon } from './Icon'

type Line = { d: string; color: string; worst: boolean }
type Summary = { name: string; speed: number; level: string; color: string; lines: Line[] }
const SIZE = 76

/** Tarjeta por zona: croquis de sus calles según el escenario base y su tramo más congestionado. */
export function ZoneCards({ zones, onPick }: { zones: Zone[]; onPick: (id: string) => void }) {
  const [summary, setSummary] = useState<Record<string, Summary>>({})
  useEffect(() => {
    let live = true
    for (const z of zones) {
      Promise.all([api.getMap(z.id), api.startRun(z.baseline_scenario_id).then((r) => waitRun(r.id, () => {})).then((r) => api.getEdges(r.id))]).then(([map, edges]) => {
        const streets = map.features.filter((f) => f.properties.kind === 'edge')
        const worst = edges.flatMap((e) => {
          const name = streets.find((f) => f.properties.id === e.edge_id)?.properties.name
          return name && (e.vehicles ?? 30) >= 30 ? [{ ...e, name }] : []
        }).sort((a, b) => b.congestion - a.congestion)[0]
        if (!live || !worst) return
        // Proyección simple al cuadro: misma escala en ambos ejes (cos 33° ≈ 0,84).
        const [cx, cy] = z.center
        const half = Math.max((z.bbox[2] - z.bbox[0]) * 0.84, z.bbox[3] - z.bbox[1]) / 2
        const px = ([x, y]: number[]) => [SIZE / 2 + ((x - cx) * 0.84 / half) * (SIZE / 2), SIZE / 2 - ((y - cy) / half) * (SIZE / 2)]
        const lines = streets.map((f) => {
          const level = edges.find((e) => e.edge_id === f.properties.id)?.congestion
          return { d: 'M' + (f.geometry.coordinates as number[][]).map((p) => px(p).map((v) => v.toFixed(1)).join(' ')).join('L'), color: level == null ? '#5b6a90' : levelOf(level).color, worst: f.properties.id === worst.edge_id }
        }).sort((a, b) => Number(a.worst) - Number(b.worst))
        const level = levelOf(worst.congestion)
        setSummary((all) => ({ ...all, [z.id]: { name: worst.name, speed: worst.mean_speed_kmh, level: level.label, color: level.color, lines } }))
      }, () => {}) // sin datos, la tarjeta muestra solo el nombre
    }
    return () => { live = false }
  }, [zones])
  return <div className="zones">
    <h2>Elige una zona</h2>
    <div className="list">{zones.map((z, i) => {
      const s = summary[z.id]
      return <motion.button key={z.id} onClick={() => onPick(z.id)} initial={{ opacity: 0 }} animate={{ opacity: 1 }} transition={{ delay: .12 + i * .08 }} style={{ ['--sev' as string]: s?.color ?? '#5b6a90' }}>
        <svg viewBox={`0 0 ${SIZE} ${SIZE}`} aria-hidden="true">
          {s?.lines.map((l) => <motion.path key={l.d} d={l.d} fill="none" stroke={l.worst ? l.color : '#7d8cb5'} strokeWidth={l.worst ? 5 : 3} strokeLinecap="round" strokeLinejoin="round" initial={{ pathLength: 0 }} animate={{ pathLength: 1 }} transition={{ duration: .9, delay: .2 + i * .12 }} />)}
        </svg>
        <span className="info"><b>{z.name}</b><small>{s ? s.name : z.demand_profile}</small></span>
        <span className="speed">{s && <><span><strong>{s.speed}</strong> km/h</span><em><i />{s.level}</em></>}</span>
        <Icon name="arrow" />
      </motion.button>
    })}</div>
  </div>
}
