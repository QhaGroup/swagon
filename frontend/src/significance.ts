import type { Comparison } from './api'
import { display, num } from './format'

type Metric = Comparison['metrics'][number]

/** Texto para un cambio que el backend marca como `significant: false` (contrato 0.6.0). */
export const NOISE = 'Sin diferencia distinguible del ruido'

/** false solo si el backend dice que no se distingue del ruido; null/undefined (runs antiguos) cuenta como antes. */
export const isNoise = (significant: boolean | null | undefined) => significant === false

/** Clase de color de una métrica: gris si es ruido, verde/rojo según la dirección si no. */
export const toneOf = (m: Metric) => isNoise(m.significant) ? 'noise' : m.delta === 0 ? '' : m.improved ? 'good' : 'bad'

const sign = (v: number, text: string) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${text}`

/** "IC 95%: +1,2 a +5,8 s". Ambos extremos en la misma unidad (minutos si alguno pasa de 60 s). Null si falta un extremo. */
export function ciText(low: number | null | undefined, high: number | null | undefined, unit: string) {
  if (low == null || high == null) return null
  const u = display(Math.max(Math.abs(low), Math.abs(high)), unit)
  const f = u.unit === unit ? 1 : 60
  const v = (x: number) => sign(x, num(Math.abs(x) / f))
  return `IC 95%: ${v(low)} a ${v(high)} ${u.unit}`
}

/** "12 réplicas · IC 95% · 30 min medidos tras 15 min de calentamiento". Null en runs antiguos. */
export function methodText(m: Comparison['method']) {
  if (!m) return null
  const min = (s: number) => display(s, 's').text
  const parts = [`${m.replications} ${m.replications === 1 ? 'réplica' : 'réplicas'}`, `IC ${num(m.confidence * 100, 0)}%`]
  parts.push(m.warmup_s > 0 ? `${min(m.measure_s)} medidos tras ${min(m.warmup_s)} de calentamiento` : `${min(m.measure_s)} medidos`)
  return parts.join(' · ')
}
