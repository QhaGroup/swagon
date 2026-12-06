import { describe, expect, it } from 'vitest'
import { display, num } from '../format'

describe('format', () => {
  it('pasa los tiempos largos a minutos con coma decimal', () => {
    expect(display(314, 's')).toMatchObject({ unit: 'min', text: '5,2 min' })
    expect(display(110.5, 's').text).toBe('1,8 min')
  })
  it('deja bajo un minuto en segundos y no toca otras unidades', () => {
    expect(display(45, 's')).toMatchObject({ unit: 's', value: 45 })
    expect(display(18.9, 'km/h').text).toBe('18,9 km/h')
  })
  it('usa signo negativo con valor absoluto largo en minutos', () => {
    expect(display(-120, 's').unit).toBe('min')
    expect(num(25.3)).toBe('25,3')
  })
})
