import { useEffect, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import BlurText from './reactbits/BlurText'
import ShinyText from './reactbits/ShinyText'

const SECONDS = 3.5
/** Cada frase describe algo que el producto ya hace; ninguna promete datos que no tenemos. */
const lines = [
  { tag: 'Antes de construir', soft: 'Prueba el cambio.', bold: 'Evita el error.', body: <>Simula una <b>pista de bus</b>, un <b>cierre</b> o un <b>semáforo</b> sobre la red de calles de la zona y compáralo con la situación actual.</> },
  { tag: 'Más allá del promedio', soft: 'El promedio no lo cuenta todo.', bold: 'Calle por calle sí.', body: <>Ves qué calles <b>mejoran</b> y cuáles <b>empeoran</b>, y te avisamos cuando un promedio puede <b>engañar</b>.</> },
  { tag: 'Comparación justa', soft: 'Misma demanda,', bold: 'mismo punto de partida.', body: <>Todas las alternativas se miden contra una <b>línea base común</b>: el sistema rechaza comparar resultados de datos distintos.</> },
  { tag: 'Impacto explicable', soft: 'Un puntaje de 0 a 100', bold: 'que puedes defender.', body: <>Se calcula con <b>reglas fijas</b>, no con una caja negra, e incluye <b>riesgo</b>, <b>complejidad</b> y la razón de cada punto.</> },
  { tag: 'Transparencia', soft: 'Cada cifra', bold: 'con su origen a la vista.', body: <>La <b>fuente de la demanda</b> y los <b>límites del modelo</b> aparecen junto al resultado, no en una nota al pie.</> },
]

/** Frases de venta que rotan en el espacio libre de la bienvenida. */
export function Pitch() {
  const [i, setI] = useState(0)
  const still = useReducedMotion()
  useEffect(() => {
    if (still) return
    const t = window.setTimeout(() => setI((n) => (n + 1) % lines.length), SECONDS * 1000)
    return () => clearTimeout(t)
  }, [i, still])
  const l = lines[i]
  return <div className="pitch" aria-live="off">
    <AnimatePresence mode="wait">
      <motion.div key={i} className="pitch-body" exit={{ opacity: 0, y: -10, filter: 'blur(6px)', transition: { duration: .22 } }}>
        <span className="pitch-tag"><ShinyText text={l.tag} color="#8db4f5" shineColor="#ffffff" speed={2.2} delay={.4} shineWidth={34} /></span>
        <div className="pitch-h" role="heading" aria-level={2}>
          <BlurText className="soft" text={l.soft} trigger="load" animateBy="words" direction="top" delay={70} stepDuration={.26} blur={9} distance={26} />
          <BlurText className="bold" text={l.bold} trigger="load" animateBy="words" direction="top" delay={70} stepDuration={.26} blur={9} distance={26} />
        </div>
        <motion.p initial={{ opacity: 0, y: 10, filter: 'blur(6px)' }} animate={{ opacity: 1, y: 0, filter: 'blur(0px)' }} transition={{ delay: .28 + (l.soft.split(' ').length + l.bold.split(' ').length) * .07, duration: .4, ease: [.22, 1, .36, 1] }}>{l.body}</motion.p>
      </motion.div>
    </AnimatePresence>
    <div className="pitch-dots" aria-hidden="true">{lines.map((x, n) => <button key={x.tag} tabIndex={-1} className={n === i ? 'on' : ''} onClick={() => setI(n)}><i style={n === i && !still ? { animationDuration: `${SECONDS}s` } : undefined} /></button>)}</div>
  </div>
}
