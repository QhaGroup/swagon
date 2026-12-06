const STEPS = ['Zona', 'Cambio', 'Simular', 'Resultado']

/** Recorrido de la demo: en qué paso está la persona (0 = zona … 3 = resultado). Los pasos anteriores quedan marcados. */
export function Steps({ at }: { at: number }) {
  return (
    <ol className="trail" aria-label="Recorrido">
      {STEPS.map((s, i) => <li key={s} className={i < at ? 'done' : i === at ? 'now' : ''} aria-current={i === at ? 'step' : undefined}><i>{i < at ? '✓' : i + 1}</i>{s}</li>)}
    </ol>
  )
}
