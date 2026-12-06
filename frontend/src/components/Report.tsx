import { motion } from 'motion/react'
import type { Comparison } from '../api'
import { Icon } from './Icon'
import { Impacts, Method, Results } from './ui'

type Props = { noisy?: boolean; zone: string; period: string; title: string; conclusion: string; comparison: Comparison; note: string; onClose: () => void }

/** Informe para presentar. Va a un costado para que el mapa de efectos siga a la vista. */
export function Report({ noisy, zone, period, title, conclusion, comparison, note, onClose }: Props) {
  const s = comparison.impact_score
  const levels = { low: 'bajo', medium: 'medio', high: 'alto' }
  return <motion.section className="report" aria-label="Informe" initial={{ opacity: 0, x: 60 }} animate={{ opacity: 1, x: 0 }} exit={{ opacity: 0, x: 60 }}>
    <header>
      <div><small>{zone} · {period}</small><h2>{title}</h2></div>
      <button className="icon" aria-label="Cerrar informe" onClick={onClose}><Icon name="close" /></button>
    </header>
    <p className="lead">{conclusion}</p>
    {noisy && <p><b>Sin diferencia distinguible del ruido</b>: la mejora o el empeoramiento promedio no se puede separar de la variación entre réplicas.</p>}
    <p><b>{s.score}/100</b> de impacto (50 es neutro) · Riesgo {levels[s.risk]} · Complejidad {levels[s.complexity]}</p>
    <Results metrics={comparison.metrics} />
    <Method method={comparison.method} />
    <h2>Calles afectadas</h2>
    <Impacts impacts={comparison.edge_impacts} onSelect={() => {}} />
    <p className="limits">{note} Exploración preliminar: modelo no calibrado; no reemplaza un estudio ni un IMIV.</p>
    <button className="primary" onClick={() => window.print()}>Imprimir o guardar PDF</button>
  </motion.section>
}
