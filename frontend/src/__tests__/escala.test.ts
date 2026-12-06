import { describe, expect, it } from 'vitest'
import { MAX_SCALE, MIN_SCALE, uiScale } from '../useUiScale'

describe('escala de la interfaz', () => {
  it('en una ventana de portátil achica los contenedores para que quepan', () => {
    expect(uiScale(1366, 650)).toBeLessThan(0.9)
    expect(uiScale(1366, 650)).toBeGreaterThanOrEqual(MIN_SCALE)
  })
  it('en una pantalla grande crece, sin pasar el tope', () => {
    expect(uiScale(1920, 1080)).toBeGreaterThan(1.1)
    expect(uiScale(5000, 3000)).toBe(MAX_SCALE)
  })
  it('nunca baja del mínimo legible, aunque la ventana sea muy baja', () => {
    expect(uiScale(1200, 300)).toBe(MIN_SCALE)
  })
  it('depende del lado que más limita: una ventana ancha pero baja escala por el alto', () => {
    expect(uiScale(2600, 700)).toBe(uiScale(1500, 700))
  })
  it('en vista angosta no escala y deja actuar la maquetación móvil', () => {
    expect(uiScale(800, 900)).toBe(1)
  })
})
