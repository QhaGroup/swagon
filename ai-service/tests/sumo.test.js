// Tests de la traducción a SUMO y de la lectura de resultados, con XML de ejemplo (sin SUMO instalado).
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';
import os from 'os';
import path from 'path';

process.env.MOCK = '1';

const { networkService } = await import('../services/index.js');
const { buildAdditional, effectiveSpeedLimits, closedEdges } = await import('../libs/sumo/scenarioBuilder.js');
const { parseResults, levelFor } = await import('../libs/sumo/resultParser.js');
const { scenarioHash } = await import('../utils/hash.js');

const fixtures = new URL('./fixtures/sumo-run/', import.meta.url).pathname;

const scenario = {
    scenarioId: 't',
    zone: 'demo',
    network: 'base',
    demandProfile: 'punta_manana',
    durationSec: 3600,
    interventions: [
        { type: 'CLOSE_EDGE', edgeId: '123456#2' },
        { type: 'CLOSE_LANE', laneId: '98765#0_2' },
        { type: 'SPEED_LIMIT', edgeId: '777#0', speedKmh: 30 },
        { type: 'TLS_OFF', tlsId: 'J42' },
    ],
};

before(() => networkService.load());

test('buildAdditional escribe rerouter, variableSpeedSign, tlLogic y edgeData', () => {
    const runDir = fs.mkdtempSync(path.join(os.tmpdir(), 'swagon-'));
    const file = buildAdditional({ scenario, network: networkService.get('demo', 'base'), runDir, warmupSec: 900, endSec: 4500 });
    const xml = fs.readFileSync(file, 'utf8');
    assert.match(xml, /<edgeData id="measure" file="edges.xml" begin="900" end="4500"/);
    assert.match(xml, /<closingReroute id="123456#2"\/>/);
    assert.match(xml, /<closingLaneReroute id="98765#0_2"\/>/);
    assert.doesNotMatch(xml, /edges="[^"]*123456#2/); // la calle cerrada no es disparador
    assert.match(xml, /<variableSpeedSign id="vss_0" lanes="777#0_0 777#0_1">\s*<step time="0" speed="8.33"\/>/);
    assert.match(xml, /<tlLogic id="J42" programID="off"/);
    fs.rmSync(runDir, { recursive: true });
});

test('parseResults mide después del calentamiento e incluye viajes sin terminar', () => {
    const { metrics, edges, loadedVehicles } = parseResults({
        runDir: fixtures,
        network: networkService.get('demo', 'base'),
        durationSec: 3600,
        warmupSec: 900,
        speedLimits: effectiveSpeedLimits(scenario),
        closed: closedEdges(scenario),
    });
    assert.equal(metrics.averageDelay, 400); // (100 + 200 + 900) / 3: el viaje sin terminar cuenta
    assert.equal(metrics.averageSpeed, 27); // solo viajes terminados
    assert.equal(metrics.completedTrips, 2);
    assert.equal(metrics.pendingTrips, 5); // 3 en ruta + 2 esperando
    assert.equal(metrics.teleports, 1);
    assert.equal(loadedVehicles, 10);
    assert.equal(metrics.truncatedTrips, 2); // destinos en calles cerradas (sumo.log)

    const byId = Object.fromEntries(edges.map((e) => [e.edgeId, e]));
    assert.equal(byId['123456#2'].level, 'CLOSED');
    assert.equal(byId['777#0'].maxQueue, 20); // 150 m / 7,5; ignora la fila de 900 m del calentamiento
    assert.equal(byId['777#0'].level, 'MEDIUM'); // 14,4 km/h contra el NUEVO límite de 30
    assert.equal(byId['55555#1'].level, 'LOW'); // muy pocos datos: no se colorea
});

test('levelFor', () => {
    assert.equal(levelFor(40, 50), 'LOW');
    assert.equal(levelFor(25, 50), 'MEDIUM');
    assert.equal(levelFor(10, 50), 'HIGH');
    assert.equal(levelFor(null, 50), 'LOW');
});

test('scenarioHash no depende del orden de las intervenciones ni del scenarioId', () => {
    const other = { ...scenario, scenarioId: 'otro', interventions: [...scenario.interventions].reverse() };
    assert.equal(scenarioHash(scenario), scenarioHash(other));
    assert.notEqual(scenarioHash(scenario), scenarioHash({ ...scenario, demandProfile: 'valle' }));
});
