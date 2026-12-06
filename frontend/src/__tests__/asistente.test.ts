import { describe, expect, it } from 'vitest'
import { isQuestion } from '../ask'

describe('preguntas al asistente', () => {
  it('reconoce preguntas con o sin signos', () => {
    for (const q of ['¿Conviene esta pista?', 'conviene cerrar Lota', 'por qué empeora Vitacura', 'Cómo mejora el flujo', 'qué pasa si cierro esta calle', '¿Vale la pena?']) expect(isQuestion(q), q).toBe(true)
  })
  it('las órdenes de simulación siguen yendo a las reglas', () => {
    for (const q of ['30 km/h en Vitacura', 'cerrar una pista en Lota', 'pista solo bus en Andrés Bello', 'más verde en el semáforo']) expect(isQuestion(q), q).toBe(false)
  })
})
