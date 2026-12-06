// Reglas comunes a todas las zonas. Las redes y perfiles de demanda de cada zona
// están en sumo/zones/<zona>/zone.json.

export const INTERVENTION_TYPES = ['CLOSE_EDGE', 'CLOSE_LANE', 'SPEED_LIMIT', 'TLS_OFF'];

export const DEFAULT_DURATION_SEC = 3600;
export const MAX_DURATION_SEC = 3 * 3600;
