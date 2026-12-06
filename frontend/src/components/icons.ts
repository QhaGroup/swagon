/* Iconos propios de SWAGON: grilla 24, trazo 1.7, relleno suave del mismo color (duotono). */
const soft = (d: string) => `<path d="${d}" fill="currentColor" fill-opacity=".16" stroke="none"/>`
const dot = (x: number, y: number, r = 1.4) => `<circle cx="${x}" cy="${y}" r="${r}" fill="currentColor" stroke="none"/>`
const line = (d: string) => `<path d="${d}"/>`

export const icons = {
  pin: soft('M12 21c-4-3.6-7-7.2-7-11a7 7 0 0 1 14 0c0 3.8-3 7.4-7 11Z') + line('M12 21c-4-3.6-7-7.2-7-11a7 7 0 0 1 14 0c0 3.8-3 7.4-7 11Z') + dot(12, 10, 2.4),
  clock: soft('M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18Z') + line('M12 3a9 9 0 1 0 0 18 9 9 0 0 0 0-18ZM12 7.5V12l3.2 2'),
  arrow: line('M4.5 12h15M13.5 6l6 6-6 6'),
  check: line('M5 12.5l4.5 4.5L19 7.5'),
  chevron: line('M6 9l6 6 6-6'),
  close: line('M6.5 6.5l11 11M17.5 6.5l-11 11'),
  light: soft('M8 4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2Z') + line('M8 4a2 2 0 0 1 2-2h4a2 2 0 0 1 2 2v13a2 2 0 0 1-2 2h-4a2 2 0 0 1-2-2ZM12 19v3M5 6h3M16 6h3M5 12h3M16 12h3') + dot(12, 6) + dot(12, 10.5) + dot(12, 15),
  layers: soft('M12 3 3 8l9 5 9-5Z') + line('M12 3 3 8l9 5 9-5ZM3 12.5l9 5 9-5M3 17l9 5 9-5'),
  road: soft('M8.5 3h7L20 21H4Z') + line('M8.5 3 4 21M15.5 3 20 21M12 4.5v2.5M12 10.5v3M12 17v3'),
  bus: soft('M5 6a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v11H5Z') + line('M5 6a3 3 0 0 1 3-3h8a3 3 0 0 1 3 3v11H5ZM5 11h14M9 6h6M7.5 17v2.5M16.5 17v2.5M3 8v3M21 8v3') + dot(8.5, 14, 1.2) + dot(15.5, 14, 1.2),
  traffic: soft('M3 15l2-5h8l2 5v3H3Z') + line('M3 18v-3l2-5h8l2 5v3H3ZM3 15h12M5 18v2M13 18v2M17 6h4M16 10h5M18 14h3') + dot(6, 16.5, .9) + dot(12, 16.5, .9),
}
export type IconName = keyof typeof icons
export const svg = (name: IconName, size = 16) => `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${icons[name]}</svg>`

/** Marcador de paradero para el mapa (SVG autocontenido). */
export const stopMarker = `<svg xmlns="http://www.w3.org/2000/svg" width="44" height="44" viewBox="0 0 22 22"><rect x="1" y="1" width="20" height="20" rx="6" fill="#0f1222" stroke="#fff" stroke-width="1.6"/><rect x="6" y="5" width="10" height="10" rx="2.2" fill="#fff"/><path d="M6.8 9.5h8.4" stroke="#0f1222" stroke-width="1.2"/><circle cx="8.6" cy="12.4" r=".9" fill="#0f1222"/><circle cx="13.4" cy="12.4" r=".9" fill="#0f1222"/><path d="M8 15v1.800M14 15v1.800" stroke="#fff" stroke-width="1.600" stroke-linecap="round"/></svg>`
