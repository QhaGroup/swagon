import { groups } from '../map/context'
import { layerOptions, type Layer } from '../layers'
import { CheckGroup, ChoiceGroup, Dropdown } from './Dropdown'
import { Icon } from './Icon'

const LAYER_HINT: Record<Layer, string> = {
  congestion: 'Qué tan lleno está cada tramo',
  lanes: 'Cuántas pistas tiene cada calle',
  speed: 'Velocidad medida respecto del límite',
  busable: 'Calles que admiten pista exclusiva de bus',
}
export const layerName = (l: Layer) => layerOptions.find(([v]) => v === l)![1]

/** Un solo lugar para todo lo que cambia lo que se ve en el mapa: capa de las calles, modo y capas del entorno. */
export function MapView({ layer, onLayer, layerLocked, mode, onMode, hasBus, context, onContext }: {
  layer: Layer; onLayer: (l: Layer) => void; layerLocked: boolean
  mode: 'traffic' | 'bus'; onMode: (m: 'traffic' | 'bus') => void; hasBus: boolean
  context: string[]; onContext: (next: string[]) => void
}) {
  const shown = mode === 'bus' ? 'Buses' : layerLocked ? 'Mejora y empeora' : layerName(layer)
  return <Dropdown label="Vista del mapa" align="end" side="down" width={384} className="mapview" trigger={<>
    <Icon name="road" size={15} /><span className="mv-now">{shown}</span>{context.length > 0 && <b>+{context.length}</b>}<Icon name="chevron" size={13} />
  </>}>
    {hasBus && <ChoiceGroup title="Qué mostrar" value={mode} onChange={onMode} options={[{ value: 'traffic', label: 'Tráfico', hint: 'Estado de las calles' }, { value: 'bus', label: 'Buses', hint: 'Buses por hora (GTFS)' }]} />}
    {mode === 'traffic' && <ChoiceGroup title="Colorear las calles por" value={layer} onChange={onLayer} disabled={layerLocked}
      options={layerOptions.map(([v, l]) => ({ value: v, label: l === 'Vs. límite' ? 'Velocidad vs. límite' : l, hint: LAYER_HINT[v] }))}
      note={layerLocked ? 'Con «Cambios» las calles se pintan por mejora o empeora. Elige «Antes» o «Después» para otras capas.' : undefined} />}
    <CheckGroup title="Entorno" subtitle="Qué hay alrededor de las calles" items={groups.map((g) => ({ id: g.id, label: g.title, hint: g.hint, color: g.color }))} active={context} onChange={onContext}
      note="Fuente: OpenStreetMap. Puede estar incompleto: si algo no aparece, no significa que no exista." />
  </Dropdown>
}
