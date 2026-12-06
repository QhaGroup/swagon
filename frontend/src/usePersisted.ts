import { useState } from 'react'

/** Preferencia de interfaz que se recuerda entre visitas (p. ej. si un contenedor está plegado). Si el navegador no deja guardar, sigue funcionando. */
export function usePersisted(key: string, initial: boolean): [boolean, (v: boolean) => void] {
  const [value, set] = useState(() => {
    try { const v = localStorage.getItem(key); return v === null ? initial : v === '1' } catch { return initial }
  })
  return [value, (v) => { set(v); try { localStorage.setItem(key, v ? '1' : '0') } catch { /* sin almacenamiento */ } }]
}
