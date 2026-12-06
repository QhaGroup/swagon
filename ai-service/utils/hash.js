import crypto from 'crypto';

// Hash estable del escenario: mismas opciones e intervenciones (en cualquier orden) → mismo hash.
// No incluye scenarioId, que es solo una etiqueta.
export const normalizeScenario = (scenario) => ({
    zone: scenario.zone,
    network: scenario.network,
    demandProfile: scenario.demandProfile,
    durationSec: scenario.durationSec,
    interventions: [...(scenario.interventions || [])]
        .map((i) => Object.fromEntries(Object.entries(i).sort(([a], [b]) => a.localeCompare(b))))
        .sort((a, b) => JSON.stringify(a).localeCompare(JSON.stringify(b))),
});

export const scenarioHash = (scenario) =>
    crypto.createHash('sha1').update(JSON.stringify(normalizeScenario(scenario))).digest('hex').slice(0, 16);
