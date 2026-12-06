import { useEffect, useRef, useState } from 'react'
import { isMock, type ReportFormat } from '../api'
import { deliverReport } from '../report'
import { Icon } from './Icon'

/** Informe de la evaluación: PDF para descargar o versión web. En la demo ficticia abre el informe en pantalla. */
export function ReportButton({ scenarioId, onLocal }: { scenarioId: string; onLocal: () => void }) {
  const [open, setOpen] = useState(false)
  const [busy, setBusy] = useState<ReportFormat | null>(null)
  const [note, setNote] = useState('')
  const box = useRef<HTMLDivElement>(null)

  useEffect(() => {
    if (!open) return
    const out = (e: PointerEvent) => { if (!box.current?.contains(e.target as Node)) setOpen(false) }
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape') setOpen(false) }
    document.addEventListener('pointerdown', out); document.addEventListener('keydown', esc)
    return () => { document.removeEventListener('pointerdown', out); document.removeEventListener('keydown', esc) }
  }, [open])
  useEffect(() => { setNote(''); setOpen(false) }, [scenarioId])

  async function get(format: ReportFormat) {
    setBusy(format); setNote('')
    try { setNote((await deliverReport(scenarioId, format)) ?? ''); setOpen(false) }
    catch (e) { setNote(e instanceof Error ? e.message : 'No se pudo generar el informe.') }
    finally { setBusy(null) }
  }

  return <div className="report-btn" ref={box}>
    <button className="primary" aria-haspopup="menu" aria-expanded={open} onClick={() => isMock ? onLocal() : setOpen((o) => !o)}>Informe</button>
    {open && <div className="menu" role="menu">
      <button role="menuitem" disabled={!!busy} onClick={() => get('pdf')}><Icon name="arrow" size={15} /><span>{busy === 'pdf' ? 'Generando PDF…' : 'Descargar PDF'}<small>Para adjuntar o imprimir</small></span></button>
      <button role="menuitem" disabled={!!busy} onClick={() => get('html')}><Icon name="arrow" size={15} /><span>{busy === 'html' ? 'Abriendo…' : 'Ver en una pestaña'}<small>Versión web del informe</small></span></button>
    </div>}
    {note && <p className="report-note" role="alert">{note}</p>}
  </div>
}
