import { useState } from 'react'

/** Preferencia de interfaz que se recuerda entre visitas (p. ej. si un contenedor está plegado). Si el navegador no deja guardar, sigue funcionando. */
export function usePersisted(key: string, initial: boolean): [boolean, (v: boolean) => void] {
  const [value, set] = useState(() => {
    try { const v = localStorage.getItem(key); return v === null ? initial : v === '1' } catch { return initial }
  })
  return [value, (v) => { set(v); try { localStorage.setItem(key, v ? '1' : '0') } catch { /* sin almacenamiento */ } }]
}

/** Igual que `usePersisted`, para un número opcional (p. ej. el ancho que el usuario eligió para un panel). `null` = sin preferencia. */
export function usePersistedNumber(key: string): [number | null, (v: number | null) => void] {
  const [value, set] = useState<number | null>(() => {
    try { const v = Number(localStorage.getItem(key)); return Number.isFinite(v) && v > 0 ? v : null } catch { return null }
  })
  return [value, (v) => { set(v); try { if (v === null) localStorage.removeItem(key); else localStorage.setItem(key, String(Math.round(v))) } catch { /* sin almacenamiento */ } }]
}
