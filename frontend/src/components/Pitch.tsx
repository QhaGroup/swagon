import { useEffect, useState } from 'react'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'

const SECONDS = 6
// Una sola curva para todo (rápida al inicio, se asienta suave): el texto se siente de una pieza y no suelto palabra por palabra.
const EASE = [.16, 1, .3, 1] as const
const group = { show: { transition: { staggerChildren: .12, delayChildren: .04 } }, out: { opacity: 0, transition: { duration: .3, ease: 'easeIn' as const } } }
const rise = { hidden: { y: '108%' }, show: { y: 0, transition: { duration: .85, ease: EASE } } }
const fade = { hidden: { opacity: 0, y: 14 }, show: { opacity: 1, y: 0, transition: { duration: .8, ease: EASE } } }
const slide = { hidden: { opacity: 0, x: -10 }, show: { opacity: 1, x: 0, transition: { duration: .7, ease: EASE } } }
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
      <motion.div key={i} className="pitch-body" variants={group} initial="hidden" animate="show" exit="out">
        <motion.span className="pitch-tag" variants={slide}>{l.tag}</motion.span>
        <div className="pitch-h" role="heading" aria-level={2}>
          <span className="mask"><motion.p className="soft" variants={rise}>{l.soft}</motion.p></span>
          <span className="mask"><motion.p className="bold" variants={rise}>{l.bold}</motion.p></span>
        </div>
        <motion.p variants={fade}>{l.body}</motion.p>
      </motion.div>
    </AnimatePresence>
    <div className="pitch-dots" aria-hidden="true">{lines.map((x, n) => <button key={x.tag} tabIndex={-1} className={n === i ? 'on' : ''} onClick={() => setI(n)}><i style={n === i && !still ? { animationDuration: `${SECONDS}s` } : undefined} /></button>)}</div>
  </div>
}
