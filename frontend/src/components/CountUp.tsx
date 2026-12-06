import { useEffect, useState } from 'react'

/** Número que sube hasta su valor al aparecer. */
export function CountUp({ value, ms = 900 }: { value: number; ms?: number }) {
  const [shown, setShown] = useState(0)
  useEffect(() => {
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return setShown(value)
    let frame = 0
    const start = performance.now()
    const tick = (t: number) => {
      const p = Math.max(0, Math.min(1, (t - start) / ms))
      setShown(p === 1 ? value : value * (1 - (1 - p) ** 3))
      if (p < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [value, ms])
  return <>{shown.toLocaleString('es-CL', { maximumFractionDigits: Number.isInteger(value) ? 0 : 1 })}</>
}
