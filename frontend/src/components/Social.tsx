import { GROUPS, type Affected, type Group } from '../map/social'
import { Icon } from './Icon'
import { Collapse } from './Dropdown'

const COLOR: Record<Group, string> = { salud: '#ff6b8a', educacion: '#ffc94d', seguridad: '#5ab0ff', municipal: '#b18cff' }

/** Pestaña "Social afectado": qué servicios públicos quedan junto a calles que la medida empeora o mejora. */
export function Social({ worse, better, total, onSelect }: { worse: Affected[]; better: Affected[]; total: number; onSelect: (streetId: string) => void }) {
  const counts = GROUPS.map((g) => ({ ...g, n: worse.filter((a) => a.service.group === g.id).length })).filter((g) => g.n > 0)
  return <section className="social" aria-label="Social afectado">
    <div className={`sc-head ${worse.length ? 'bad' : 'ok'}`}>
      <b>{worse.length}</b>
      <span>{worse.length === 0 ? 'Ningún servicio público queda junto a una calle que empeore' : worse.length === 1 ? 'servicio público junto a una calle que empeora' : 'servicios públicos junto a calles que empeoran'}<small>{total} servicios revisados en la zona · a menos de 100 m de la calle</small></span>
    </div>
    {counts.length > 0 && <div className="sc-groups">{counts.map((g) => <span key={g.id}><i style={{ background: COLOR[g.id] }} />{g.label} {g.n}</span>)}</div>}
    {worse.map(({ service, worse: streets }) => <button key={`${service.name}${service.coordinates}`} className="sc-row" onClick={() => onSelect(streets[0].id)}>
      <i style={{ background: COLOR[service.group] }} aria-hidden />
      <span><b>{service.name}</b><small>{service.kind} · {streets[0].name}, a {streets[0].metres} m{streets.length > 1 ? ` · +${streets.length - 1} ${streets.length === 2 ? 'calle' : 'calles'}` : ''}</small></span>
      <em className="bad">+{streets[0].deltaPts} pts<small>{Math.round(streets[0].from)} → {Math.round(streets[0].to)} km/h</small></em>
    </button>)}
    {better.length > 0 && <Collapse className="sc-better" title={<><Icon name="check" size={14} />{better.length} {better.length === 1 ? 'servicio mejora' : 'servicios mejoran'} su acceso</>}>
      {better.map(({ service, better: streets }) => <button key={`${service.name}${service.coordinates}`} className="sc-row" onClick={() => onSelect(streets[0].id)}>
        <i style={{ background: COLOR[service.group] }} aria-hidden />
        <span><b>{service.name}</b><small>{service.kind} · {streets[0].name}, a {streets[0].metres} m</small></span>
        <em className="good">{streets[0].deltaPts} pts</em>
      </button>)}
    </Collapse>}
    <p className="sc-note">Mide el tráfico de las calles de acceso según el modelo (congestión y velocidad). No es un tiempo de respuesta de ambulancias, bomberos ni carabineros. Servicios de OpenStreetMap: puede haber ausentes.</p>
  </section>
}
