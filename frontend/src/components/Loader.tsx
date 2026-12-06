import { motion } from 'motion/react'
import Counter from './reactbits/Counter'
import { Icon } from './Icon'

const steps = ['Preparar escenario', 'Situación actual', 'Tu propuesta', 'Comparar']
// Las dos rutas del isotipo.
const routes = [{ d: 'M2 58H32Q42 58 42 68V98', color: '#22d3ee' }, { d: 'M98 42H68Q58 42 58 32V2', color: '#a78bfa' }]

/** Estado de la simulación: el cruce de la marca, avance y pasos. */
export function Loader({ progress, step }: { progress: number; step: number }) {
  const percent = Math.round(Math.max(progress, step / steps.length / 4) * 100)
  return <div className="loader" role="status">
    <svg viewBox="0 0 100 100" className="cross" aria-hidden="true">
      <path d="M34 0H66V34H100V66H66V100H34V66H0V34H34Z" fill="#e8edf5" />
      <path d="M50 0V30M50 70V100M0 50H30M70 50H100" stroke="#fff" strokeWidth="3" strokeDasharray="6 6" />
      {routes.map((r, i) => <motion.path key={r.color} d={r.d} fill="none" stroke={r.color} strokeWidth="8" strokeLinecap="round"
        initial={{ pathLength: 0 }} animate={{ pathLength: [0, 1, 1], pathOffset: [0, 0, 1] }}
        transition={{ duration: 1.8, repeat: Infinity, delay: i * 0.45, ease: 'easeInOut' }} />)}
    </svg>
    <div className="percent"><Counter value={percent} fontSize={46} fontWeight={700} /><span>%</span></div>
    <p>Simulando tu propuesta</p>
    <small className="muted">Se corren varias réplicas en paralelo: según el equipo, puede tardar varios minutos.</small>
    <div className="bar"><motion.i animate={{ width: `${Math.max(4, percent)}%` }} transition={{ type: 'spring', stiffness: 90, damping: 20 }} /></div>
    <ol>{steps.map((t, i) => <motion.li key={t} className={i < step ? 'done' : i === step ? 'now' : ''} initial={{ opacity: 0, y: 10 }} animate={{ opacity: 1, y: 0 }} transition={{ delay: i * 0.08 }}>
      <i>{i < step && <motion.span initial={{ scale: 0 }} animate={{ scale: 1 }} transition={{ type: 'spring', stiffness: 500, damping: 18 }}><Icon name="check" size={12} /></motion.span>}</i>{t}
    </motion.li>)}</ol>
  </div>
}
