import icon from '../assets/swagon-icono.svg'

/** Isotipo y nombre. El texto va en HTML para que cargue la fuente de la marca. */
export function Logo({ size = 28 }: { size?: number }) {
  return <span className="logo" style={{ fontSize: size * 0.78 }}><img src={icon} alt="" width={size} height={size} />swagon</span>
}
