import { useRef, useState, type KeyboardEvent, type PointerEvent } from 'react'

type Props = { width: number; onChange: (w: number) => void; onReset: () => void; min?: number; max?: () => number }

/** Asa para ensanchar o angostar el panel derecho: arrastrando, con flechas del teclado, o doble clic para volver al ancho original. */
export function DrawerGrip({ width, onChange, onReset, min = 320, max = () => 760 }: Props) {
  const [drag, setDrag] = useState(false)
  const start = useRef({ x: 0, w: 0 })
  // El panel vive en un lienzo escalado (--ui): los píxeles del puntero se pasan a píxeles del lienzo.
  const ui = () => Number(getComputedStyle(document.documentElement).getPropertyValue('--ui')) || 1
  const clamp = (w: number) => Math.round(Math.min(max(), Math.max(min, w)))
  const down = (e: PointerEvent<HTMLDivElement>) => { try { e.currentTarget.setPointerCapture(e.pointerId) } catch { /* puntero ya liberado: se sigue sin captura */ } start.current = { x: e.clientX, w: width }; setDrag(true) }
  const move = (e: PointerEvent<HTMLDivElement>) => { if (drag) onChange(clamp(start.current.w + (start.current.x - e.clientX) / ui())) }
  const key = (e: KeyboardEvent<HTMLDivElement>) => {
    const step = e.shiftKey ? 80 : 24
    if (e.key === 'ArrowLeft') { e.preventDefault(); onChange(clamp(width + step)) }
    else if (e.key === 'ArrowRight') { e.preventDefault(); onChange(clamp(width - step)) }
    else if (e.key === 'Home') { e.preventDefault(); onReset() }
  }
  return <div className="dw-grip" role="separator" aria-orientation="vertical" aria-label="Ancho del panel: arrastra o usa las flechas" aria-valuemin={min} aria-valuemax={max()} aria-valuenow={width}
    tabIndex={0} data-drag={drag || undefined} onPointerDown={down} onPointerMove={move} onPointerUp={() => setDrag(false)} onPointerCancel={() => setDrag(false)} onDoubleClick={onReset} onKeyDown={key} title="Arrastra para ajustar el ancho · doble clic: tamaño original" />
}
