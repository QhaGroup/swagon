import fs from 'fs';
import path from 'path';

// Traduce el escenario (JSON) a un archivo de intervenciones de SUMO (.add.xml).
//
//   CLOSE_EDGE  → rerouter con closingReroute (los autos se desvían)
//   CLOSE_LANE  → rerouter con closingLaneReroute
//   SPEED_LIMIT → variableSpeedSign sobre todas las pistas de la calle
//   TLS_OFF     → tlLogic con programID="off" (SUMO apaga el semáforo y usa la prioridad del cruce)
//
// Además define edgeData: estadísticas por calle medidas DESPUÉS del calentamiento.

const esc = (s) => String(s).replace(/&/g, '&amp;').replace(/"/g, '&quot;').replace(/</g, '&lt;');
const kmhToMs = (kmh) => (kmh / 3.6).toFixed(2);

export const buildAdditional = ({ scenario, network, runDir, warmupSec, endSec }) => {
    const lines = ['<additional>'];

    // Estadísticas por calle solo en la ventana medida (sin el calentamiento).
    lines.push(
        `    <edgeData id="measure" file="edges.xml" begin="${warmupSec}" end="${endSec}" excludeEmpty="true" withInternal="false"/>`
    );

    const closures = scenario.interventions.filter((i) => i.type === 'CLOSE_EDGE' || i.type === 'CLOSE_LANE');
    if (closures.length) {
        // El rerouter se pone en TODAS las calles de la zona: cualquier auto que pase por una
        // se entera del cierre y recalcula su ruta. En una zona chica es lo más simple y seguro.
        const allEdges = [...network.edges.keys()];
        const closed = new Set(closures.filter((c) => c.edgeId).map((c) => c.edgeId));
        const triggerEdges = allEdges.filter((e) => !closed.has(e));

        lines.push(`    <rerouter id="closures" edges="${esc(triggerEdges.join(' '))}">`);
        lines.push(`        <interval begin="0" end="${endSec}">`);
        for (const c of closures) {
            if (c.type === 'CLOSE_EDGE') lines.push(`            <closingReroute id="${esc(c.edgeId)}"/>`);
            else lines.push(`            <closingLaneReroute id="${esc(c.laneId)}"/>`);
        }
        lines.push('        </interval>');
        lines.push('    </rerouter>');
    }

    for (const [i, s] of scenario.interventions.filter((x) => x.type === 'SPEED_LIMIT').entries()) {
        const edge = network.edges.get(s.edgeId);
        lines.push(`    <variableSpeedSign id="vss_${i}" lanes="${esc(edge.laneIds.join(' '))}">`);
        lines.push(`        <step time="0" speed="${kmhToMs(s.speedKmh)}"/>`);
        lines.push('    </variableSpeedSign>');
    }

    // Ojo: SUMO usa la prioridad del cruce, no exactamente la regla chilena de "preferencia al de la derecha".
    // Para eso habría que regenerar la red con netconvert (cruce tipo right_before_left).
    for (const t of scenario.interventions.filter((x) => x.type === 'TLS_OFF')) {
        lines.push(`    <tlLogic id="${esc(t.tlsId)}" programID="off" offset="0" type="static"/>`);
    }

    lines.push('</additional>');

    const file = path.join(runDir, 'scenario.add.xml');
    fs.writeFileSync(file, lines.join('\n') + '\n');
    return file;
};

// Velocidad máxima vigente por calle en este escenario (para calcular el nivel de congestión).
// Si se bajó la velocidad con SPEED_LIMIT, se compara contra el nuevo límite y no contra el original.
export const effectiveSpeedLimits = (scenario) => {
    const limits = new Map();
    for (const s of scenario.interventions.filter((x) => x.type === 'SPEED_LIMIT')) limits.set(s.edgeId, s.speedKmh);
    return limits;
};

export const closedEdges = (scenario) =>
    new Set(scenario.interventions.filter((x) => x.type === 'CLOSE_EDGE').map((x) => x.edgeId));
