import config from '../config/index.js';
import networkService from '../services/network/network.service.js';
import { INTERVENTION_TYPES, DEFAULT_DURATION_SEC, MAX_DURATION_SEC } from '../config/catalog.js';
import { ok, fail } from '../utils/response.js';

const bad = (message) => fail(400, 'INVALID_SCENARIO', message);
const unknown = (message) => fail(400, 'UNKNOWN_ID', message);

// Valida un Scenario del contrato y lo devuelve con valores por defecto.
// "zone" es opcional: si no viene, se usa la zona por defecto (DEFAULT_ZONE).
// Revisa que cada ID exista en la zona y red elegidas: un ID inexistente → 400 UNKNOWN_ID.
export const validateScenario = (body) => {
    if (!body || typeof body !== 'object') return bad('Falta el escenario');

    const zone = networkService.resolveZoneId(body.zone);
    if (!networkService.getZone(zone)) return unknown(`Zona desconocida: ${body.zone}`);

    const scenario = {
        scenarioId: body.scenarioId ? String(body.scenarioId) : 'sin-id',
        zone,
        network: body.network || networkService.defaultNetworkId(zone),
        demandProfile: body.demandProfile || networkService.defaultDemandProfileId(zone),
        durationSec: body.durationSec === undefined ? DEFAULT_DURATION_SEC : Number(body.durationSec),
        interventions: body.interventions ?? [],
    };

    if (!networkService.has(zone, scenario.network)) return unknown(`Red desconocida en "${zone}": ${scenario.network}`);
    if (!networkService.getDemandProfile(zone, scenario.demandProfile)) {
        return unknown(`Perfil de demanda desconocido en "${zone}": ${scenario.demandProfile}`);
    }
    if (!Number.isFinite(scenario.durationSec) || scenario.durationSec < 300 || scenario.durationSec > MAX_DURATION_SEC) {
        return bad(`durationSec debe estar entre 300 y ${MAX_DURATION_SEC}`);
    }
    // La demanda de la zona cubre un tiempo fijo (demandEndSec en zone.json). Si la simulación dura más,
    // al final ya no entran autos, la red se vacía y las métricas dejan de ser comparables.
    const demandEndSec = networkService.getZone(zone).demandEndSec;
    if (demandEndSec && config.sumo.warmupSec + scenario.durationSec > demandEndSec) {
        const max = demandEndSec - config.sumo.warmupSec;
        return bad(`durationSec máximo en "${zone}": ${max} s (la demanda cubre ${demandEndSec} s, incluido el calentamiento)`);
    }
    if (!Array.isArray(scenario.interventions)) return bad('interventions debe ser una lista');

    const net = scenario.network;
    const where_ = `"${zone}/${net}"`;
    const clean = [];

    for (const [i, it] of scenario.interventions.entries()) {
        const where = `interventions[${i}]`;
        if (!it || !INTERVENTION_TYPES.includes(it.type)) {
            return bad(`${where}: tipo inválido. Válidos: ${INTERVENTION_TYPES.join(', ')}`);
        }

        switch (it.type) {
            case 'CLOSE_EDGE':
                if (!networkService.getEdge(zone, net, it.edgeId)) return unknown(`${where}: calle desconocida en ${where_}: ${it.edgeId}`);
                clean.push({ type: it.type, edgeId: it.edgeId });
                break;

            case 'CLOSE_LANE':
                if (!networkService.getLane(zone, net, it.laneId)) return unknown(`${where}: pista desconocida en ${where_}: ${it.laneId}`);
                clean.push({ type: it.type, laneId: it.laneId });
                break;

            case 'SPEED_LIMIT': {
                if (!networkService.getEdge(zone, net, it.edgeId)) return unknown(`${where}: calle desconocida en ${where_}: ${it.edgeId}`);
                const speedKmh = Number(it.speedKmh);
                if (!Number.isFinite(speedKmh) || speedKmh < 5 || speedKmh > 130) {
                    return bad(`${where}: speedKmh debe estar entre 5 y 130`);
                }
                clean.push({ type: it.type, edgeId: it.edgeId, speedKmh });
                break;
            }

            case 'TLS_OFF':
                if (!networkService.hasTls(zone, net, it.tlsId)) return unknown(`${where}: semáforo desconocido en ${where_}: ${it.tlsId}`);
                clean.push({ type: it.type, tlsId: it.tlsId });
                break;
        }
    }

    // Dos intervenciones sobre la misma calle se contradicen (ej. cerrar y cambiar velocidad).
    const edgeKeys = clean.filter((c) => c.edgeId).map((c) => c.edgeId);
    const repeated = edgeKeys.find((id, i) => edgeKeys.indexOf(id) !== i);
    if (repeated) return bad(`Hay más de una intervención sobre la calle ${repeated}`);

    return ok({ ...scenario, interventions: clean });
};
