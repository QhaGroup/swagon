import { useEffect, useRef, useState, type ReactNode } from 'react'
import { motion, useInView } from 'motion/react'
import { Icon } from './Icon'
import { CountUp } from './CountUp'
import { Logo } from './Logo'
import type { IconName } from './icons'

const EASE = [.16, 1, .3, 1] as const
const VIEW = { once: true, amount: .2 }
const rise = { hidden: { opacity: 0, y: 24 }, show: { opacity: 1, y: 0, transition: { duration: .8, ease: EASE } } }
const list = { hidden: {}, show: { transition: { staggerChildren: .09 } } }

/* ---------- Mini simulación en vivo: autos en una grilla y una calle que se puede cerrar ---------- */

type Pt = [number, number]
const W = 1000, H = 560
const XS = [100, 300, 500, 700, 900], YS = [70, 210, 350, 490]
// Lota es la vertical x=500. Si se cierra, quienes la usaban bajan por x=300 y vuelven por y=490.
const ROUTES: { pts: Pt[]; detour?: Pt[]; cars: number }[] = [
  { pts: [[500, -30], [500, H + 30]], detour: [[500, -30], [500, 70], [300, 70], [300, 490], [500, 490], [500, H + 30]], cars: 14 },
  { pts: [[-30, 210], [W + 30, 210]], cars: 9 },
  { pts: [[300, H + 30], [300, -30]], cars: 7 },
  { pts: [[W + 30, 490], [-30, 490]], cars: 8 },
  { pts: [[700, -30], [700, H + 30]], cars: 8 },
  { pts: [[-30, 350], [W + 30, 350]], cars: 8 },
  { pts: [[W + 30, 70], [-30, 70]], cars: 6 },
]
const VMAX = 120 // px/s

const lengthOf = (pts: Pt[]) => pts.slice(1).reduce((a, p, i) => a + Math.hypot(p[0] - pts[i][0], p[1] - pts[i][1]), 0)
function at(pts: Pt[], s: number): { p: Pt; dir: Pt; turn: number } {
  for (let i = 1; i < pts.length; i++) {
    const [ax, ay] = pts[i - 1], [bx, by] = pts[i], l = Math.hypot(bx - ax, by - ay)
    // turn: distancia a la próxima esquina donde el auto dobla (Infinity si sigue derecho)
    if (s <= l || i === pts.length - 1) { const t = Math.min(1, s / l); return { p: [ax + (bx - ax) * t, ay + (by - ay) * t], dir: [(bx - ax) / l, (by - ay) / l], turn: i < pts.length - 1 ? l - s : Infinity } }
    s -= l
  }
  return { p: pts[0], dir: [1, 0], turn: Infinity }
}
/** Tramo de calle (entre dos cruces) en el que está un punto. */
function segOf([x, y]: Pt): string | null {
  const vx = XS.find((v) => Math.abs(v - x) < 2), hy = YS.find((v) => Math.abs(v - y) < 2)
  if (vx !== undefined) return `v${vx}:${YS.filter((v) => v <= y).length}`
  if (hy !== undefined) return `h${hy}:${XS.filter((v) => v <= x).length}`
  return null
}

type Car = { r: number; s: number; v: number }
const makeCars = () => ROUTES.flatMap((r, ri) => { const L = lengthOf(r.pts); return Array.from({ length: r.cars }, (_, k): Car => ({ r: ri, s: (k / r.cars) * L + Math.random() * 20, v: VMAX })) })
function useSim(closed: boolean, running: boolean) {
  const [initial] = useState(makeCars)
  const cars = useRef<Car[]>(initial)
  const closedRef = useRef(closed)
  const [stats, setStats] = useState({ kmh: 0, stopped: 0 })
  // Al cerrar o abrir Lota, los autos de esa ruta pasan a la otra.
  useEffect(() => {
    if (closedRef.current === closed) return
    const r = ROUTES[0], from = closed ? r.pts : r.detour!, to = closed ? r.detour! : r.pts
    // al cerrar avanzan proporcional por el desvío; al reabrir se reparten de nuevo por Lota (la fila se disuelve)
    const own = cars.current.filter((c) => c.r === 0)
    own.forEach((c, k) => { c.s = closed ? (c.s / lengthOf(from)) * lengthOf(to) : (k / own.length) * lengthOf(to); if (!closed) c.v = VMAX * .6 })
    closedRef.current = closed
  }, [closed])
  const canvas = useRef<HTMLCanvasElement>(null)
  useEffect(() => {
    const cv = canvas.current; if (!cv) return
    const ctx = cv.getContext('2d')!; const dpr = Math.min(2, window.devicePixelRatio || 1)
    cv.width = W * dpr; cv.height = H * dpr; ctx.scale(dpr, dpr)
    let raf = 0, last = performance.now(), acc = 0
    const routeOf = (c: Car) => (c.r === 0 && closedRef.current ? ROUTES[0].detour! : ROUTES[c.r].pts)
    const frame = (t: number) => {
      const dt = Math.min(.05, (t - last) / 1000); last = t
      // densidad por tramo
      const dens = new Map<string, number>()
      const pos = cars.current.map((c) => { const a = at(routeOf(c), c.s); const k = segOf(a.p); if (k) dens.set(k, (dens.get(k) ?? 0) + 1); return { ...a, k } })
      cars.current.forEach((c, i) => {
        const d = pos[i].k ? dens.get(pos[i].k!)! : 0
        // los autos frenan al doblar y cuando la cuadra está llena: así se forma la fila del desvío
        const turning = pos[i].turn < 45
        const target = VMAX * Math.max(.06, 1 - Math.max(0, d - 3) / 5) * (turning ? .3 : 1)
        c.v += (target - c.v) * Math.min(1, dt * 3)
        if (running) c.s += c.v * dt
        const L = lengthOf(routeOf(c)); if (c.s > L) c.s -= L
      })
      // dibujo
      ctx.clearRect(0, 0, W, H)
      ctx.lineCap = 'round'
      ctx.strokeStyle = '#1b1f28'; ctx.lineWidth = 22
      XS.forEach((x) => { ctx.beginPath(); ctx.moveTo(x, -10); ctx.lineTo(x, H + 10); ctx.stroke() })
      YS.forEach((y) => { ctx.beginPath(); ctx.moveTo(-10, y); ctx.lineTo(W + 10, y); ctx.stroke() })
      dens.forEach((n, k) => {
        if (n < 3) return
        const heat = Math.min(1, (n - 2) / 6)
        ctx.strokeStyle = heat > .55 ? `rgba(255,77,94,${.35 + heat * .5})` : `rgba(255,180,84,${.3 + heat * .5})`
        ctx.lineWidth = 8
        const [axis, rest] = k.slice(1).split(':'); const line = +axis, idx = +rest
        ctx.beginPath()
        if (k[0] === 'v') { const y0 = idx === 0 ? -10 : YS[idx - 1], y1 = idx >= YS.length ? H + 10 : YS[idx]; ctx.moveTo(line, y0); ctx.lineTo(line, y1) }
        else { const x0 = idx === 0 ? -10 : XS[idx - 1], x1 = idx >= XS.length ? W + 10 : XS[idx]; ctx.moveTo(x0, line); ctx.lineTo(x1, line) }
        ctx.stroke()
      })
      if (closedRef.current) {
        ctx.setLineDash([2, 12]); ctx.strokeStyle = '#ff4d5e'; ctx.lineWidth = 6
        ctx.beginPath(); ctx.moveTo(500, 82); ctx.lineTo(500, 478); ctx.stroke(); ctx.setLineDash([])
        ctx.fillStyle = '#0b0c10'; ctx.strokeStyle = '#ff4d5e'; ctx.lineWidth = 3
        ctx.beginPath(); ctx.arc(500, 280, 17, 0, Math.PI * 2); ctx.fill(); ctx.stroke()
        ctx.strokeStyle = '#fff'; ctx.beginPath(); ctx.moveTo(493, 273); ctx.lineTo(507, 287); ctx.moveTo(507, 273); ctx.lineTo(493, 287); ctx.stroke()
      }
      let slow = 0, sum = 0
      cars.current.forEach((c, i) => {
        const { p: [x, y], dir: [dx, dy] } = pos[i]; const r = c.v / VMAX
        sum += c.v; if (r < .3) slow++
        const off = 5 // pista según sentido
        ctx.save(); ctx.translate(x - dy * off, y + dx * off); ctx.rotate(Math.atan2(dy, dx))
        ctx.fillStyle = r < .3 ? '#ff6b78' : r < .6 ? '#ffc46b' : '#e9edf5'
        ctx.shadowColor = ctx.fillStyle; ctx.shadowBlur = 8
        ctx.beginPath(); ctx.roundRect(-7, -3.5, 14, 7, 2.5); ctx.fill(); ctx.restore()
      })
      acc += dt
      if (acc > .4) { acc = 0; setStats({ kmh: Math.round((sum / cars.current.length / VMAX) * 50), stopped: slow }) }
      raf = requestAnimationFrame(frame)
    }
    raf = requestAnimationFrame(frame)
    return () => cancelAnimationFrame(raf)
  }, [running])
  return { canvas, stats }
}

function LiveSim() {
  const box = useRef<HTMLDivElement>(null)
  const visible = useInView(box, { amount: .15 })
  const [closed, setClosed] = useState(false)
  const still = typeof matchMedia !== 'undefined' && matchMedia('(prefers-reduced-motion: reduce)').matches
  const { canvas, stats } = useSim(closed, visible && !still)
  return <div className="l-live" ref={box}>
    <canvas ref={canvas} aria-label="Simulación de tránsito en una grilla de calles" role="img" />
    <div className="l-live-ui">
      <button type="button" className={closed ? 'on' : ''} onClick={() => setClosed((v) => !v)} aria-pressed={closed}>
        <i />{closed ? 'Reabrir Lota' : 'Cerrar una pista en Lota'}
      </button>
      <dl>
        <div><dt>Velocidad media</dt><dd>{stats.kmh}<small> km/h</small></dd></div>
        <div className={stats.stopped > 8 ? 'bad' : ''}><dt>Autos casi detenidos</dt><dd>{stats.stopped}</dd></div>
      </dl>
    </div>
    <span className="l-live-note">Ilustración. En Swagon esto se calcula sobre las calles reales de la zona.</span>
  </div>
}

/* ---------- Secciones ---------- */

function Section({ n, title, children, lead }: { n: string; title: ReactNode; lead?: ReactNode; children?: ReactNode }) {
  return <section className="l-sec">
    <motion.header variants={list} initial="hidden" whileInView="show" viewport={VIEW}>
      <motion.span className="l-n" variants={rise}>{n}</motion.span>
      <motion.h2 variants={rise}>{title}</motion.h2>
      {lead && <motion.p className="l-lead" variants={rise}>{lead}</motion.p>}
    </motion.header>
    {children}
  </section>
}

const rows: { icon: IconName; title: string; body: string }[] = [
  { icon: 'road', title: 'Cerrar una pista o una calle', body: 'Obras, eventos, ferias o un rediseño.' },
  { icon: 'traffic', title: 'Cambiar un semáforo', body: 'Más tiempo de verde, otra prioridad o apagarlo.' },
  { icon: 'bus', title: 'Pista exclusiva de buses', body: 'Cuánto gana el transporte público y quién lo paga.' },
  { icon: 'clock', title: 'Bajar la velocidad máxima', body: 'Calles más seguras, con el costo en tiempo a la vista.' },
]
const steps = [
  ['Eliges la zona', 'Un barrio real con sus calles, pistas y semáforos, en hora punta.'],
  ['Pruebas el cambio', 'Con un clic sobre el mapa, o escribiéndolo como se lo dirías a un colega.'],
  ['Ves el efecto', 'Calle por calle: dónde mejora, dónde empeora y hacia dónde se va el tránsito.'],
]
const facts = [
  ['Mismo punto de partida', 'Cada alternativa se compara contra la misma situación actual.'],
  ['Repetido varias veces', 'Si la diferencia cabe en el ruido de la simulación, se dice.'],
  ['Puntaje con reglas fijas', 'El asistente explica el resultado; no lo calcula.'],
  ['Supuestos a la vista', 'El informe dice de dónde sale la demanda y qué no modela.'],
]
const example = [
  { value: 23, suffix: '/100', label: 'puntaje de impacto', bad: true },
  { value: 33.8, prefix: '+', suffix: ' s', label: 'por cada viaje' },
  { value: 63.7, prefix: '+', suffix: '%', label: 'viajes que no alcanzan a llegar', bad: true },
  { value: 19.9, prefix: '+', suffix: '%', label: 'tiempo detenido', bad: true },
]

function Num({ value, prefix = '', suffix, label, bad }: { value: number; prefix?: string; suffix: string; label: string; bad?: boolean }) {
  const ref = useRef<HTMLDivElement>(null)
  const seen = useInView(ref, VIEW)
  return <motion.div ref={ref} className={bad ? 'bad' : ''} variants={rise}>
    <b>{prefix}{seen ? <CountUp value={value} ms={1500} /> : 0}<small>{suffix}</small></b>
    <span>{label}</span>
  </motion.div>
}

/** Landing bajo la bienvenida: explica el producto antes de entrar al mapa. */
export function Landing({ onStart }: { onStart: () => void }) {
  return <div className="landing">
    <section className="l-open">
      <motion.div className="l-open-copy" variants={list} initial="hidden" whileInView="show" viewport={VIEW}>
        <motion.h2 variants={rise}>Cerrar una pista parece un cambio chico.</motion.h2>
        <motion.p variants={rise}>El tránsito no desaparece: busca otra calle. Pruébalo aquí abajo y mira dónde termina.</motion.p>
      </motion.div>
      <LiveSim />
    </section>

    <Section n="01" title="Cómo funciona">
      <motion.ol className="l-steps" variants={list} initial="hidden" whileInView="show" viewport={VIEW}>
        {steps.map(([t, b], i) => <motion.li key={t} variants={rise}><span>{String(i + 1).padStart(2, '0')}</span><h3>{t}</h3><p>{b}</p></motion.li>)}
      </motion.ol>
    </Section>

    <Section n="02" title="Qué puedes probar" lead="Las medidas que un municipio decide todas las semanas.">
      <motion.ul className="l-rows" variants={list} initial="hidden" whileInView="show" viewport={VIEW}>
        {rows.map((r) => <motion.li key={r.title} variants={rise}><Icon name={r.icon} size={22} /><h3>{r.title}</h3><p>{r.body}</p></motion.li>)}
      </motion.ul>
    </Section>

    <Section n="03" title={<>Un caso real: una pista menos en Lota, Providencia.</>} lead="Hora punta de la mañana. Esto es lo que entregó la simulación.">
      <motion.div className="l-nums" variants={list} initial="hidden" whileInView="show" viewport={VIEW}>
        {example.map((e) => <Num key={e.label} {...e} />)}
      </motion.div>
      <motion.p className="l-aside" initial={{ opacity: 0 }} whileInView={{ opacity: 1 }} viewport={VIEW} transition={{ delay: .5, duration: .8 }}>
        Las calles que más empeoran no son Lota: son <b>Adelaida La Fetra</b> y <b>Josué Smith Solar</b>, a una cuadra.
      </motion.p>
    </Section>

    <Section n="04" title="Y si algo no se entiende, se pregunta.">
      <motion.div className="l-chat" variants={list} initial="hidden" whileInView="show" viewport={VIEW}>
        <motion.p className="q" variants={rise}>¿Por qué empeora la zona?</motion.p>
        <motion.p className="a" variants={rise}>Al cerrar la pista, los viajes pendientes suben y la demora promedio aumenta casi 20 %. La congestión se mueve a calles cercanas como Adelaida La Fetra y Josué Smith Solar.</motion.p>
      </motion.div>
    </Section>

    <Section n="05" title="Por qué se puede confiar en el resultado">
      <motion.dl className="l-facts" variants={list} initial="hidden" whileInView="show" viewport={VIEW}>
        {facts.map(([t, b]) => <motion.div key={t} variants={rise}><dt>{t}</dt><dd>{b}</dd></motion.div>)}
      </motion.dl>
    </Section>

    <section className="l-final">
      <motion.div variants={list} initial="hidden" whileInView="show" viewport={VIEW}>
        <motion.h2 variants={rise}>Primero se prueba en Swagon.<br />Después en la calle.</motion.h2>
        <motion.button variants={rise} type="button" className="l-cta" onClick={onStart}>Comenzar<Icon name="arrow" /></motion.button>
      </motion.div>
    </section>

    <footer className="l-foot"><Logo size={20} /><span>Gemelo digital de movilidad urbana · Santiago</span></footer>
  </div>
}
