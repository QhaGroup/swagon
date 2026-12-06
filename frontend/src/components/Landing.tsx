import { useRef, type ReactNode } from 'react'
import { motion, useInView } from 'motion/react'
import { Icon } from './Icon'
import { CountUp } from './CountUp'
import { Logo } from './Logo'
import type { IconName } from './icons'

const EASE = [.16, 1, .3, 1] as const
const VIEW = { once: true, amount: .25 }
const group = { hidden: {}, show: { transition: { staggerChildren: .1 } } }
const up = { hidden: { opacity: 0, y: 28 }, show: { opacity: 1, y: 0, transition: { duration: .7, ease: EASE } } }

type Card = { icon?: IconName; emoji?: string; title: string; body: ReactNode; tone?: 'hot' | 'cool' }

const problems: Card[] = [
  { emoji: '🎲', title: 'Se decide por intuición', body: 'Cierres, semáforos y pistas nuevas sin ver el efecto en las calles vecinas.' },
  { emoji: '⏳', title: 'Los estudios tardan meses', body: 'Llegan cuando la decisión ya se tomó, o no llegan.' },
  { emoji: '🚧', title: 'El error se paga en la calle', body: 'Tacos, reclamos y una medida difícil de revertir.', tone: 'hot' },
]
const steps: Card[] = [
  { icon: 'pin', title: 'Elige una zona real', body: 'Calles, pistas y semáforos reales, en hora punta.' },
  { icon: 'road', title: 'Prueba un cambio', body: 'Un clic, o pídelo en palabras simples.' },
  { icon: 'light', title: 'Entiende el impacto', body: 'Qué mejora, qué empeora y hacia dónde se va el tránsito.' },
]
const changes: Card[] = [
  { emoji: '⛔', title: 'Cerrar una pista o calle', body: 'Por obras, eventos o rediseño.' },
  { icon: 'traffic', title: 'Cambiar un semáforo', body: 'Más verde, otra prioridad o apagarlo.' },
  { icon: 'bus', title: 'Pista exclusiva de buses', body: 'Priorizar el transporte público.' },
  { icon: 'clock', title: 'Bajar la velocidad', body: 'Zonas más seguras sin adivinar el costo.' },
]
const evidence: Card[] = [
  { emoji: '🔁', title: 'Varias repeticiones', body: 'Separa el efecto real del ruido de la simulación, con un intervalo de confianza.' },
  { emoji: '⚖️', title: 'Comparación justa', body: 'Todas las alternativas se miden contra la misma situación de partida.' },
  { emoji: '🧮', title: 'Puntaje con reglas fijas', body: 'El impacto no lo inventa una IA: la IA solo lo explica.' },
  { emoji: '📄', title: 'Informe listo', body: 'Antes y después, calles afectadas y supuestos a la vista.' },
]
/** Resultado de ejemplo de una simulación real (cerrar una pista en Lota, Providencia, punta mañana). */
const example = [
  { value: 23, suffix: '/100', label: 'Impacto: empeora la zona', tone: 'hot' },
  { value: 33.8, prefix: '+', suffix: ' s', label: 'más por cada viaje' },
  { value: 63.7, prefix: '+', suffix: '%', label: 'viajes que no alcanzan a llegar', tone: 'hot' },
  { value: 19.9, prefix: '+', suffix: '%', label: 'demora promedio detenido', tone: 'hot' },
] as const

function Head({ kicker, children }: { kicker: string; children: ReactNode }) {
  return <motion.div className="l-head" variants={group} initial="hidden" whileInView="show" viewport={VIEW}>
    <motion.span className="l-kicker" variants={up}>{kicker}</motion.span>
    <motion.h2 variants={up}>{children}</motion.h2>
  </motion.div>
}

function Cards({ items, cols, numbered }: { items: Card[]; cols: number; numbered?: boolean }) {
  return <motion.ul className="l-cards" style={{ ['--cols' as string]: cols }} variants={group} initial="hidden" whileInView="show" viewport={VIEW}>
    {items.map((c, i) => <motion.li key={c.title} className={c.tone} variants={up} whileHover={{ y: -6 }}>
      {numbered ? <span className="l-num">{i + 1}</span> : <span className="l-ico">{c.icon ? <Icon name={c.icon} size={26} /> : c.emoji}</span>}
      <h3>{c.title}</h3>
      <p>{c.body}</p>
    </motion.li>)}
  </motion.ul>
}

function Stat({ value, prefix = '', suffix, label, tone }: { value: number; prefix?: string; suffix: string; label: string; tone?: string }) {
  const ref = useRef<HTMLDivElement>(null)
  const seen = useInView(ref, VIEW)
  return <motion.div ref={ref} className={`l-stat ${tone ?? ''}`} variants={up}>
    <b>{prefix}{seen ? <CountUp value={value} ms={1400} /> : 0}<small>{suffix}</small></b>
    <span>{label}</span>
  </motion.div>
}

/** Landing bajo la bienvenida: explica el producto antes de entrar al mapa. */
export function Landing({ onStart }: { onStart: () => void }) {
  return <div className="landing">
    <section>
      <Head kicker="El problema">Se cambia la calle primero.<br /><em className="hot">Se mide el error después.</em></Head>
      <Cards items={problems} cols={3} />
    </section>

    <section>
      <Head kicker="Cómo funciona">Un barrio real, simulado.<br /><em>Respuestas en minutos.</em></Head>
      <Cards items={steps} cols={3} numbered />
    </section>

    <section>
      <Head kicker="¿Qué pasa si…?">Las decisiones de todos los días,<br />probadas antes.</Head>
      <Cards items={changes} cols={4} />
    </section>

    <section>
      <Head kicker="Ejemplo real · Providencia">¿Y si cerramos una pista en Lota?</Head>
      <div className="l-case">
        <motion.div className="l-map" initial={{ opacity: 0, x: -30 }} whileInView={{ opacity: 1, x: 0 }} viewport={VIEW} transition={{ duration: .8, ease: EASE }}>
          <svg viewBox="0 0 800 560" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
            <g transform="rotate(-14 400 280)">
              <g stroke="#232833" strokeWidth="11" fill="none" strokeLinecap="round">
                <path d="M-200 100H1000" /><path d="M-200 260H1000" /><path d="M-200 420H1000" /><path d="M-200 580H1000" />
                <path d="M120 -200V900" /><path d="M300 -200V900" /><path d="M480 -200V900" /><path d="M660 -200V900" />
              </g>
              <path d="M300 -40V520" stroke="#ff4d5e" strokeWidth="11" strokeDasharray="4 16" strokeLinecap="round" fill="none" />
              {['M-200 260H660', 'M480 -200V420', 'M120 260V900'].map((d, i) => <motion.path key={d} d={d} fill="none" strokeLinecap="round" strokeWidth="11" stroke={i === 2 ? '#ffb454' : '#ff4d5e'}
                initial={{ pathLength: 0 }} whileInView={{ pathLength: 1 }} viewport={VIEW} transition={{ duration: 1.6, delay: .3 + i * .25, ease: 'easeInOut' }} />)}
              <circle cx="300" cy="340" r="24" fill="#0c0e13" stroke="#ff4d5e" strokeWidth="5" className="l-pulse" />
              <path d="M290 330l20 20M310 330l-20 20" stroke="#fff" strokeWidth="5" strokeLinecap="round" className="l-pulse" />
            </g>
          </svg>
          <span className="l-tag" style={{ left: 28, top: 28 }}>Lota<small>pista cerrada</small></span>
          <span className="l-tag" style={{ left: '44%', top: '26%' }}>Adelaida La Fetra<small>empeora</small></span>
          <span className="l-tag" style={{ left: '56%', top: '66%' }}>Josué Smith Solar<small>empeora</small></span>
        </motion.div>
        <motion.div className="l-stats" variants={group} initial="hidden" whileInView="show" viewport={VIEW}>
          {example.map((s) => <Stat key={s.label} {...s} />)}
        </motion.div>
      </div>
      <motion.p className="l-note" initial={{ opacity: 0 }} whileInView={{ opacity: 1 }} viewport={VIEW} transition={{ delay: .6 }}>
        El problema no se queda en Lota: se traslada a las calles vecinas. Eso es lo que hoy se descubre tarde.
      </motion.p>
    </section>

    <section>
      <Head kicker="Sin ser ingeniero de tránsito">Pregunta en palabras simples.</Head>
      <motion.div className="l-chat" variants={group} initial="hidden" whileInView="show" viewport={VIEW}>
        <motion.p className="q" variants={up}>¿Por qué empeora la zona?</motion.p>
        <motion.div className="a" variants={up}>
          <small>Asistente <i>IA</i></small>
          <p>Cerrar una pista en Lota aumenta los viajes que quedan pendientes y la demora promedio sube casi 20 %. La congestión se agrava en calles cercanas como <b>Adelaida La Fetra</b> y <b>Josué Smith Solar</b>.</p>
        </motion.div>
      </motion.div>
    </section>

    <section>
      <Head kicker="Evidencia, no promesas">Números que se pueden defender.</Head>
      <Cards items={evidence} cols={4} />
    </section>

    <section className="l-final">
      <motion.div variants={group} initial="hidden" whileInView="show" viewport={VIEW}>
        <motion.h2 variants={up}>Primero se prueba en Swagon.<br /><em>Después en la calle.</em></motion.h2>
        <motion.button variants={up} type="button" className="l-cta" onClick={onStart}>Comenzar<Icon name="arrow" /></motion.button>
      </motion.div>
    </section>

    <footer className="l-foot"><Logo size={22} /><span>Gemelo digital de movilidad urbana</span></footer>
  </div>
}
