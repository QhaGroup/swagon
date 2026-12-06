import { describe, expect, it } from 'vitest'
import { groups } from '../map/context'


describe('entorno', () => {
  it('cada grupo tiene color y nombre corto para la leyenda', () => {
    for (const g of groups) { expect(g.color).toMatch(/^#/); expect(g.short.length).toBeGreaterThan(2) }
  })
})
