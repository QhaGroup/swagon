/** Formato de cifras para el ingeniero: tiempos largos en minutos, decimales con coma. */
export const num = (v: number, max = 1) => v.toLocaleString('es-CL', { maximumFractionDigits: max })

/** 314 s → 5,2 min. Los valores bajo un minuto se quedan en segundos. */
export function display(value: number, unit: string): { value: number; unit: string; text: string } {
  const long = unit === 's' && Math.abs(value) >= 60
  const v = long ? value / 60 : value
  const u = long ? 'min' : unit
  return { value: v, unit: u, text: `${num(v)} ${u}` }
}
