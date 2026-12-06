import { api, ReportUnavailable, type ReportFormat } from './api'

/**
 * Pide el informe al backend y lo entrega: el PDF se descarga y la versión web se abre en otra pestaña.
 * Si el servidor no puede generar PDF, abre la versión web y lo avisa. Devuelve un aviso para mostrar, o null.
 */
export async function deliverReport(scenarioId: string, format: ReportFormat): Promise<string | null> {
  // La pestaña se abre antes de esperar la respuesta; si no, el navegador bloquea la ventana emergente.
  const tab = format === 'html' ? window.open('', '_blank') : null
  try {
    let note: string | null = null
    let got: { blob: Blob; filename: string }
    try { got = await api.getReport(scenarioId, format) }
    catch (e) {
      if (!(e instanceof ReportUnavailable) || format !== 'pdf') throw e
      got = await api.getReport(scenarioId, 'html')
      format = 'html'; note = 'El PDF no está disponible en este servidor; se abrió la versión web.'
    }
    const url = URL.createObjectURL(got.blob)
    if (format === 'pdf') {
      const a = Object.assign(document.createElement('a'), { href: url, download: got.filename })
      document.body.appendChild(a); a.click(); a.remove()
    } else {
      const win = tab ?? window.open('', '_blank')
      if (win) win.location.href = url; else note = 'El navegador bloqueó la ventana. Permite ventanas emergentes para ver el informe.'
    }
    setTimeout(() => URL.revokeObjectURL(url), 120_000)
    return note
  } catch (e) {
    tab?.close()
    throw e
  }
}
