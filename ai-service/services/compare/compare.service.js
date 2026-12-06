import { validateCompare } from '../../validators/compare.validator.js';
import { ok } from '../../utils/response.js';

// Compara dos SimulationResult. Es la ÚNICA implementación de la comparación:
// la usan el agente (herramienta compare) y el backend (POST /compare), así la IA
// y la tabla del frontend siempre muestran los mismos números.

const METRICS = ['averageDelay', 'averageSpeed', 'maxQueue', 'completedTrips', 'pendingTrips', 'teleports', 'truncatedTrips'];

const round = (n, d = 1) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);

const diff = (base, proposed) => {
    const delta = Number.isFinite(base) && Number.isFinite(proposed) ? proposed - base : null;
    const deltaPct = delta !== null && base !== 0 ? (delta / Math.abs(base)) * 100 : null;
    return { base: base ?? null, proposed: proposed ?? null, delta: round(delta), deltaPct: round(deltaPct) };
};

// Cuánto cambió una calle: filas, velocidad, flujo y nivel. Sirve para ordenar las más afectadas.
const impact = (e) =>
    Math.abs(e.maxQueueDelta ?? 0) * 2 +
    Math.abs(e.speedDeltaKmh ?? 0) +
    Math.abs(e.flowDelta ?? 0) / 100 +
    (e.levelBase !== e.levelProposed ? 10 : 0);

export default class CompareService {
    // POST /compare
    compareRequest = (body) => {
        const validation = validateCompare(body);
        if (!validation.success) return validation;
        const { base, proposed, limit } = validation.data;
        return ok(this.compare(base, proposed, { limit }));
    };

    compare = (base, proposed, { limit = 20 } = {}) => {
        const metrics = Object.fromEntries(
            METRICS.filter((m) => m in base.metrics || m in proposed.metrics).map((m) => [m, diff(base.metrics[m], proposed.metrics[m])])
        );

        // Las calles pueden no existir en las dos redes (ej. red "cortijo" con calles nuevas): quedan con null.
        const baseEdges = new Map(base.edges.map((e) => [e.edgeId, e]));
        const proposedEdges = new Map(proposed.edges.map((e) => [e.edgeId, e]));
        const ids = new Set([...baseEdges.keys(), ...proposedEdges.keys()]);

        const edges = [...ids]
            .map((edgeId) => {
                const b = baseEdges.get(edgeId);
                const p = proposedEdges.get(edgeId);
                const e = {
                    edgeId,
                    name: (p || b).name,
                    flowBase: b?.flow ?? null,
                    flowProposed: p?.flow ?? null,
                    speedBaseKmh: b?.speedKmh ?? null,
                    speedProposedKmh: p?.speedKmh ?? null,
                    maxQueueBase: b?.maxQueue ?? null,
                    maxQueueProposed: p?.maxQueue ?? null,
                    levelBase: b?.level ?? null,
                    levelProposed: p?.level ?? null,
                };
                e.flowDelta = diff(e.flowBase, e.flowProposed).delta;
                e.speedDeltaKmh = diff(e.speedBaseKmh, e.speedProposedKmh).delta;
                e.maxQueueDelta = diff(e.maxQueueBase, e.maxQueueProposed).delta;
                e.impact = round(impact(e));
                return e;
            })
            .filter((e) => e.impact > 0)
            .sort((a, b) => b.impact - a.impact);

        const worse = edges.filter((e) => (e.speedDeltaKmh ?? 0) < -5 || (e.maxQueueDelta ?? 0) > 3 || e.levelProposed === 'CLOSED');
        const better = edges.filter(
            (e) => e.levelProposed !== 'CLOSED' && ((e.speedDeltaKmh ?? 0) > 5 || (e.maxQueueDelta ?? 0) < -3)
        );

        return {
            baseId: base.scenarioId ?? null,
            proposedId: proposed.scenarioId ?? null,
            metrics,
            summary: { edgesWorse: worse.length, edgesBetter: better.length, edgesChanged: edges.length },
            edges: limit ? edges.slice(0, limit) : edges,
        };
    };
}
