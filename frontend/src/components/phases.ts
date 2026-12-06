import type { TrafficLight } from '../api'

type Phase = TrafficLight['phases'][number]
/** Verdes que vale la pena editar (se omiten ámbar y transiciones cortas). */
export const greens = (light: TrafficLight) => light.phases.filter((f) => /^verde/i.test(f.description ?? '') && f.duration_s >= 10)
/** Nombre de la calle de la fase, sin ids internos de la red. */
export const phaseName = (f: Phase) => (f.description ?? `Fase ${f.index}`).replace(/^verde\s*/i, '').replace(/-?\d+#\d+/g, 'calle sin nombre').replace(/Avenida /g, '') || `fase ${f.index}`
