// Tests de los endpoints en modo mock (sin SUMO ni OpenAI).  Correr: npm test
import { test, before, after } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'fs';

process.env.MOCK = '1';
process.env.ALLOWED_ORIGINS = 'http://localhost:5173';

const { default: createApp } = await import('../app.js');
const { networkService } = await import('../services/index.js');

let server;
let base;

before(async () => {
    await networkService.load();
    server = createApp().listen(0);
    base = `http://127.0.0.1:${server.address().port}`;
});

after(() => server.close());

const get = (path) => fetch(base + path);
const post = (path, body) =>
    fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: typeof body === 'string' ? body : JSON.stringify(body) });

const mock = (f) => JSON.parse(fs.readFileSync(new URL(`../mocks/${f}`, import.meta.url)));

test('GET /health', async () => {
    const res = await get('/health');
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.status, 'ok');
    assert.equal(body.mock, true);
    assert.equal(body.networks.length, 2);
});

test('GET /catalog', async () => {
    const body = await (await get('/catalog')).json();
    assert.deepEqual(body.networks.map((n) => n.id), ['base', 'cortijo']);
    assert.deepEqual(body.interventionTypes, ['CLOSE_EDGE', 'CLOSE_LANE', 'SPEED_LIMIT', 'TLS_OFF']);
});

test('GET /network devuelve GeoJSON con las propiedades del contrato', async () => {
    const body = await (await get('/network?network=cortijo')).json();
    assert.equal(body.type, 'FeatureCollection');
    const edge = body.features.find((f) => f.properties.edgeId);
    assert.deepEqual(Object.keys(edge.properties).sort(), ['edgeId', 'laneIds', 'lanes', 'name', 'speedKmh']);
});

test('GET /network con red desconocida → 400 UNKNOWN_ID', async () => {
    const res = await get('/network?network=xx');
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'UNKNOWN_ID');
});

test('GET /network/streets busca sin tildes ni "Av."', async () => {
    const body = await (await get('/network/streets?q=avenida%20el%20cortijo')).json();
    assert.deepEqual(body.streets.map((s) => s.edgeId), ['123456#2', '55555#1']);
});

test('GET /network/streets sin q → 400', async () => {
    const res = await get('/network/streets');
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'INVALID_QUERY');
});

test('POST /simulate escenario actual', async () => {
    const res = await post('/simulate', { scenarioId: 'actual', interventions: [] });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.equal(body.scenarioId, 'actual');
    for (const k of ['averageDelay', 'averageSpeed', 'maxQueue', 'completedTrips', 'pendingTrips']) assert.ok(k in body.metrics, k);
    assert.ok(body.edges.length > 0);
    assert.equal(typeof body.explanation, 'string'); // el resultado en palabras (IA)
});

test('POST /simulate con explain: false no pide la explicación', async () => {
    const body = await (await post('/simulate', { scenarioId: 'rapido', explain: false })).json();
    assert.equal(body.explanation, null);
    assert.ok(body.metrics);
});

test('POST /simulate con intervenciones válidas', async () => {
    const res = await post('/simulate', {
        scenarioId: 'mix',
        interventions: [
            { type: 'CLOSE_EDGE', edgeId: '123456#2' },
            { type: 'CLOSE_LANE', laneId: '98765#0_2' },
            { type: 'SPEED_LIMIT', edgeId: '777#0', speedKmh: 30 },
            { type: 'TLS_OFF', tlsId: 'J42' },
        ],
    });
    assert.equal(res.status, 200);
    assert.equal((await res.json()).scenarioId, 'mix');
});

test('POST /simulate errores de validación', async (t) => {
    const cases = [
        [{ interventions: [{ type: 'CLOSE_EDGE', edgeId: 'nope' }] }, 'UNKNOWN_ID'],
        [{ interventions: [{ type: 'CLOSE_LANE', laneId: 'nope_0' }] }, 'UNKNOWN_ID'],
        [{ interventions: [{ type: 'TLS_OFF', tlsId: 'nope' }] }, 'UNKNOWN_ID'],
        [{ network: 'xx' }, 'UNKNOWN_ID'],
        [{ demandProfile: 'xx' }, 'UNKNOWN_ID'],
        [{ interventions: [{ type: 'BOOM' }] }, 'INVALID_SCENARIO'],
        [{ interventions: [{ type: 'SPEED_LIMIT', edgeId: '777#0', speedKmh: 500 }] }, 'INVALID_SCENARIO'],
        [{ durationSec: 10 }, 'INVALID_SCENARIO'],
        [{ interventions: 'x' }, 'INVALID_SCENARIO'],
        [{ interventions: [{ type: 'CLOSE_EDGE', edgeId: '777#0' }, { type: 'SPEED_LIMIT', edgeId: '777#0', speedKmh: 30 }] }, 'INVALID_SCENARIO'],
    ];
    for (const [body, error] of cases) {
        await t.test(JSON.stringify(body), async () => {
            const res = await post('/simulate', body);
            assert.equal(res.status, 400);
            assert.equal((await res.json()).error, error);
        });
    }
});

test('POST /simulate con JSON inválido → 400 INVALID_JSON', async () => {
    const res = await post('/simulate', '{bad');
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'INVALID_JSON');
});

test('POST /compare', async () => {
    const res = await post('/compare', { base: mock('simulate.base.json'), proposed: mock('simulate.proposed.json'), limit: 3 });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.deepEqual(body.metrics.averageDelay, { base: 85, proposed: 142.3, delta: 57.3, deltaPct: 67.4 });
    assert.equal(body.edges.length, 3);
    assert.equal(body.edges[0].edgeId, '55555#1'); // la más afectada primero
    assert.equal(body.summary.edgesBetter, 0); // una calle cerrada no cuenta como "mejor"
});

test('POST /compare sin resultados → 400', async () => {
    const res = await post('/compare', { base: {} });
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'INVALID_COMPARISON');
});

test('POST /agent', async () => {
    const res = await post('/agent', { question: '¿Qué pasa si cierro El Cortijo?' });
    assert.equal(res.status, 200);
    const body = await res.json();
    assert.ok(body.answer);
    assert.ok(Array.isArray(body.affectedEdges));
    assert.ok(Array.isArray(body.scenariosRun));
});

test('POST /agent sin pregunta → 400', async () => {
    const res = await post('/agent', {});
    assert.equal(res.status, 400);
    assert.equal((await res.json()).error, 'INVALID_QUESTION');
});

test('CORS: origen no permitido → 403', async () => {
    const res = await fetch(base + '/catalog', { headers: { Origin: 'http://malo.com' } });
    assert.equal(res.status, 403);
});

test('Ruta inexistente → 404', async () => {
    const res = await get('/nada');
    assert.equal(res.status, 404);
    assert.equal((await res.json()).error, 'NOT_FOUND');
});

test('GET /catalog incluye las zonas y la zona por defecto', async () => {
    const body = await (await get('/catalog')).json();
    assert.equal(body.defaultZone, 'demo');
    const zone = body.zones.find((z) => z.id === 'demo');
    assert.deepEqual(zone.networks, [{ id: 'base', label: 'Red actual' }, { id: 'cortijo', label: 'Con acceso desde Vespucio Norte' }]);
    assert.equal(zone.calibrated, false);
    assert.ok(Array.isArray(zone.bbox) && zone.bbox.length === 4);
    assert.ok(!('dir' in zone)); // no expone rutas internas
});

test('Zona explícita y zona desconocida', async () => {
    assert.equal((await post('/simulate', { zone: 'demo', scenarioId: 'z' })).status, 200);
    for (const res of [await post('/simulate', { zone: 'marte' }), await get('/network?zone=marte'), await get('/network/streets?zone=marte&q=av')]) {
        assert.equal(res.status, 400);
        assert.equal((await res.json()).error, 'UNKNOWN_ID');
    }
});
