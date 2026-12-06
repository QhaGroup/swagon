import { useEffect } from 'react'

/** Referencia de diseño: la interfaz se compuso para ~1500×800 px de ventana útil. */
const REF_W = 1500, REF_H = 800
export const MIN_SCALE = 0.72, MAX_SCALE = 1.35

/** Escala de la interfaz según el espacio real de la ventana. Con poco espacio los contenedores se achican juntos; con mucho, crecen. */
export function uiScale(width: number, height: number) {
  if (width < 981) return 1 // vista angosta: la maquetación móvil del CSS se encarga
  const s = Math.min(width / REF_W, height / REF_H)
  return Math.round(Math.min(MAX_SCALE, Math.max(MIN_SCALE, s)) * 100) / 100
}

/** Publica --ui en la raíz y la mantiene al día al redimensionar o cambiar el zoom del navegador. */
export function useUiScale() {
  useEffect(() => {
    const apply = () => document.documentElement.style.setProperty('--ui', String(uiScale(window.innerWidth, window.innerHeight)))
    apply()
    window.addEventListener('resize', apply)
    return () => window.removeEventListener('resize', apply)
  }, [])
}
