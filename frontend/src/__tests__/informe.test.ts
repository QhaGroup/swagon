// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const getReport = vi.fn()
vi.mock('../api', async () => {
  class ReportUnavailable extends Error {}
  return { api: { getReport: (...a: unknown[]) => getReport(...a) }, ReportUnavailable }
})
const { deliverReport } = await import('../report')
const { ReportUnavailable } = await import('../api')

const blob = (t: string) => new Blob([t])
let clicked: string[] = []
beforeEach(() => {
  getReport.mockReset(); clicked = []
  URL.createObjectURL = vi.fn(() => 'blob:x'); URL.revokeObjectURL = vi.fn()
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { clicked.push(this.download) })
})
afterEach(() => vi.restoreAllMocks())

describe('entrega del informe', () => {
  it('descarga el PDF con el nombre que manda el servidor', async () => {
    getReport.mockResolvedValue({ blob: blob('pdf'), filename: 'swagon-cerrar-una-pista-en-lota.pdf' })
    expect(await deliverReport('scn', 'pdf')).toBeNull()
    expect(getReport).toHaveBeenCalledWith('scn', 'pdf')
    expect(clicked).toEqual(['swagon-cerrar-una-pista-en-lota.pdf'])
  })
  it('si el servidor no tiene PDF, entrega la versión web y lo avisa', async () => {
    getReport.mockRejectedValueOnce(new ReportUnavailable('sin PDF')).mockResolvedValueOnce({ blob: blob('<html>'), filename: 'x.html' })
    const tab = { location: { href: '' }, close: vi.fn() }
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
    const note = await deliverReport('scn', 'pdf')
    expect(getReport).toHaveBeenNthCalledWith(2, 'scn', 'html')
    expect(note).toMatch(/PDF no está disponible/)
    expect(tab.location.href).toBe('blob:x')
  })
  it('abre la versión web en una pestaña pedida antes de esperar al servidor', async () => {
    const tab = { location: { href: '' }, close: vi.fn() }
    const open = vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
    getReport.mockResolvedValue({ blob: blob('<html>'), filename: 'x.html' })
    await deliverReport('scn', 'html')
    expect(open).toHaveBeenCalledTimes(1)
    expect(tab.location.href).toBe('blob:x')
  })
  it('avisa si el navegador bloquea la ventana', async () => {
    vi.spyOn(window, 'open').mockReturnValue(null)
    getReport.mockResolvedValue({ blob: blob('<html>'), filename: 'x.html' })
    expect(await deliverReport('scn', 'html')).toMatch(/bloque/)
  })
  it('cierra la pestaña vacía y propaga el error si el servidor falla', async () => {
    const tab = { location: { href: '' }, close: vi.fn() }
    vi.spyOn(window, 'open').mockReturnValue(tab as unknown as Window)
    getReport.mockRejectedValue(new Error('Error 409'))
    await expect(deliverReport('scn', 'html')).rejects.toThrow('Error 409')
    expect(tab.close).toHaveBeenCalled()
  })
  it('un error real del PDF no se esconde detrás del respaldo web', async () => {
    getReport.mockRejectedValue(new Error('Error 404'))
    await expect(deliverReport('scn', 'pdf')).rejects.toThrow('Error 404')
    expect(getReport).toHaveBeenCalledTimes(1)
  })
})
