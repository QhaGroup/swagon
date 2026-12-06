import fs from 'fs';
import path from 'path';
import { XMLParser } from 'fast-xml-parser';


// Lee los XML de salida de SUMO y arma el SimulationResult del contrato.
//
// Decisiones para que la comparación sea justa:
//  - Solo se mide lo que pasa DESPUÉS del calentamiento (la red parte vacía).
//  - averageDelay incluye los viajes que no alcanzaron a terminar: si no, un escenario
//    que atasca la red se vería MEJOR, porque los autos atascados no entrarían al promedio.
//  - El nivel de congestión compara contra el límite vigente (incluido un SPEED_LIMIT nuevo).

const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '',
    parseAttributeValue: true,
    isArray: (name) => ['tripinfo', 'data', 'lane', 'interval', 'edge'].includes(name),
});

const VEHICLE_LENGTH_M = 7.5; // largo del auto + espacio, para pasar metros de fila a autos
const MIN_SAMPLED_SECONDS = 60; // con menos datos que esto, no se colorea como congestionada

const read = (runDir, file) => {
    const p = path.join(runDir, file);
    return fs.existsSync(p) ? parser.parse(fs.readFileSync(p, 'utf8')) : null;
};

const round = (n, d = 1) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);
const avg = (xs) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);
const edgeOfLane = (laneId) => laneId.replace(/_\d+$/, '');

export const levelFor = (speedKmh, limitKmh) => {
    if (speedKmh == null || !limitKmh) return 'LOW';
    const ratio = speedKmh / limitKmh;
    if (ratio >= 0.7) return 'LOW';
    if (ratio >= 0.4) return 'MEDIUM';
    return 'HIGH';
};

export const parseResults = ({ runDir, network, durationSec, warmupSec, speedLimits, closed }) => {
    // --- Viajes (tripinfo.xml) ---
    const trips = read(runDir, 'tripinfo.xml')?.tripinfos?.tripinfo || [];
    const measured = trips.filter((t) => t.depart >= warmupSec);
    const finished = measured.filter((t) => t.arrival >= 0);

    const averageDelay = avg(measured.map((t) => t.timeLoss).filter(Number.isFinite));
    const averageSpeed = avg(finished.filter((t) => t.duration > 0).map((t) => (t.routeLength / t.duration) * 3.6));
    const completedTrips = trips.filter((t) => t.arrival >= warmupSec).length;

    // --- Totales (stats.xml) ---
    const stats = read(runDir, 'stats.xml')?.statistics || {};
    const vehicles = stats.vehicles || {};
    const pendingTrips = (vehicles.running || 0) + (vehicles.waiting || 0); // en ruta o sin poder entrar al final
    const teleports = stats.teleports?.total || 0;

    // --- Viajes recortados (sumo.log): autos cuyo destino era una calle cerrada.
    // SUMO los termina antes y los cuenta como llegados, lo que puede hacer ver un cierre MEJOR de lo que es.
    // Con demanda solo en el borde de la zona (randomTrips --fringe-factor max) debería ser 0.
    const logPath = path.join(runDir, 'sumo.log');
    const log = fs.existsSync(logPath) ? fs.readFileSync(logPath, 'utf8') : '';
    const truncatedTrips = (log.match(/Cannot keep (destination|departure) edge .* due to closed edges/g) || []).length;

    // --- Filas (queue.xml): por calle, máximo en el tiempo de la suma de sus pistas ---
    const queueByEdge = new Map();
    for (const step of read(runDir, 'queue.xml')?.['queue-export']?.data || []) {
        if (step.timestep < warmupSec) continue;
        const perEdge = new Map();
        for (const lane of step.lanes?.lane || []) {
            const e = edgeOfLane(lane.id);
            perEdge.set(e, (perEdge.get(e) || 0) + (lane.queueing_length || 0));
        }
        for (const [e, meters] of perEdge) queueByEdge.set(e, Math.max(queueByEdge.get(e) || 0, meters));
    }

    // --- Por calle (edges.xml) ---
    const interval = read(runDir, 'edges.xml')?.meandata?.interval?.[0];
    const windowSec = interval ? interval.end - interval.begin : durationSec;
    const edgeData = new Map((interval?.edge || []).map((e) => [String(e.id), e]));

    const edges = [...network.edges.values()].map((edge) => {
        const d = edgeData.get(edge.edgeId);
        const maxQueue = Math.round((queueByEdge.get(edge.edgeId) || 0) / VEHICLE_LENGTH_M);

        if (closed.has(edge.edgeId)) {
            return { edgeId: edge.edgeId, name: edge.name, flow: 0, speedKmh: null, maxQueue, level: 'CLOSED' };
        }

        const flow = d ? Math.round((((d.entered || 0) + (d.departed || 0)) * 3600) / windowSec) : 0;
        const speedKmh = d && Number.isFinite(d.speed) ? round(d.speed * 3.6) : null;
        const limit = speedLimits.get(edge.edgeId) ?? edge.speedKmh;
        const enoughData = d && (d.sampledSeconds || 0) >= MIN_SAMPLED_SECONDS;

        return {
            edgeId: edge.edgeId,
            name: edge.name,
            flow,
            speedKmh,
            maxQueue,
            level: enoughData ? levelFor(speedKmh, limit) : 'LOW',
        };
    });

    return {
        loadedVehicles: vehicles.loaded ?? null,
        metrics: {
            averageDelay: round(averageDelay),
            averageSpeed: round(averageSpeed),
            maxQueue: Math.max(0, ...edges.map((e) => e.maxQueue)),
            completedTrips,
            pendingTrips,
            teleports,
            truncatedTrips,
        },
        edges,
    };
};
