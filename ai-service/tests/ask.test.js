// POST /ask sobre simulation-api, con OpenAI y simulation-api falsos (sin red).
import { test } from 'node:test';
import assert from 'node:assert/strict';

const { default: AskService } = await import('../services/ask/ask.service.js');

const comparison = (id, score, edges = ['e1', 'e2']) => ({
    scenario: { id, name: `Escenario ${id}`, interventions: [{ type: 'LANE_CLOSURE', summary: 'Cierre de la pista derecha en Lota' }] },
    metrics: [{ key: 'avg_travel_time', label: 'Tiempo de viaje', unit: 's', baseline: 150, proposed: 165, delta_pct: 10, improved: false }],
    impact_score: { score, stars: 1, complexity: 'medium', risk: 'high', worsened_edges: 2, rationale: ['Tiempo de viaje empeora 10%'] },
    edge_impacts: edges.map((e) => ({ edge_id: e, name: `Calle ${e}`, effect: 'worsened', is_intervened: false, baseline_congestion: 0.2, proposed_congestion: 0.6, baseline_speed_kmh: 30, proposed_speed_kmh: 10 })),
    trip_analysis: { paired_trips: 100, lost_trips: 10, new_trips: 2, mean_delta_s: 12, share_worse: 0.2, share_better: 0.05, warnings: ['8 viajes ya no terminan.'] },
});

const fakeApi = (overrides = {}) => {
    const calls = [];
    const comps = { scn_1: comparison('scn_1', 30), preset_ok: comparison('preset_ok', 54), preset_bad: comparison('preset_bad', 20), scn_new: comparison('scn_new', 45) };
    return {
        calls,
        getComparison: async (id) => (calls.push(['comparison', id]), comps[id]),
        listScenarios: async () => [
            { id: 'preset_ok', name: 'Más verde', is_preset: true, latest_run: { status: 'DONE' } },
            { id: 'preset_bad', name: 'Peor', is_preset: true, latest_run: { status: 'DONE' } },
            { id: 'scn_1', name: 'Actual', is_preset: false, latest_run: { status: 'DONE' } },
        ],
        getMap: async () => ({ features: [{ properties: { kind: 'edge', id: 'e1', name: 'Lota', lanes: 2, speed_kmh: 50, allows_bus_lane: true } }] }),
        createScenario: async (body) => (calls.push(['create', body]), { id: 'scn_new' }),
        startRun: async () => ({ id: 'run_1' }),
        waitRun: async () => ({ status: 'DONE' }),
        ...overrides,
    };
};

const fakeClient = (...replies) => {
    const calls = [];
    return { calls, chat: { completions: { create: async (req) => (calls.push(req), { choices: [{ message: { content: JSON.stringify(replies.shift()) } }] }) } } };
};

test('con scenario_id: explica con los números de simulation-api y valida la recomendación', async () => {
    const client = fakeClient({ answer: 'Empeora.', recommendation: { text: 'Prueba Más verde', scenario_id: 'preset_ok' }, affected_edges: ['e2', 'inventado'] });
    const res = await new AskService({ client, api: fakeApi() }).ask({ question: '¿Qué pasa?', zone_id: 'z', scenario_id: 'scn_1' });
    assert.equal(res.success, true);
    assert.deepEqual(res.data, { answer: 'Empeora.', scenario_id: 'scn_1', recommendation: { text: 'Prueba Más verde', scenario_id: 'preset_ok' }, affected_edges: ['e2'], assumptions: [], zone_id: null, zone_status: null });
    const facts = JSON.parse(client.calls[0].messages[1].content);
    assert.equal(facts.impactScore.score, 30);
    assert.equal(facts.analisisViajeAViaje.yaNoTerminanNeto, 8);
    assert.deepEqual(facts.alternativas.map((a) => a.scenario_id).sort(), ['preset_bad', 'preset_ok']);
});

test('descarta recomendaciones peores que el escenario actual o con IDs inventados', async () => {
    for (const id of ['preset_bad', 'no-existe']) {
        const client = fakeClient({ answer: 'x', recommendation: { text: 'y', scenario_id: id }, affected_edges: [] });
        const res = await new AskService({ client, api: fakeApi() }).ask({ question: 'q', zone_id: 'z', scenario_id: 'scn_1' });
        assert.equal(res.data.recommendation, null);
        assert.deepEqual(res.data.affected_edges, ['e1', 'e2']); // sin IDs válidos: las más afectadas
    }
});

test('sin scenario_id: interpreta, crea y simula en simulation-api', async () => {
    const api = fakeApi();
    const client = fakeClient({ type: 'LANE_CLOSURE', street_name: null, use_selected_edge: true, speed_kmh: null, reason: '' }, { answer: 'ok', recommendation: null, affected_edges: ['e1'] });
    const res = await new AskService({ client, api }).ask({ question: '¿Y si cierro esta calle?', zone_id: 'z', selected_edge_id: 'e1' });
    assert.equal(res.data.scenario_id, 'scn_new');
    const created = api.calls.find((c) => c[0] === 'create')[1];
    assert.deepEqual(created.interventions, [{ type: 'LANE_CLOSURE', params: { edge_id: 'e1', lane_index: 0 } }]);
});

test('pregunta fuera del catálogo: 422 sin crear escenarios', async () => {
    const api = fakeApi();
    const client = fakeClient({ type: null, street_name: null, use_selected_edge: false, speed_kmh: null, reason: 'Semáforos no soportados' });
    const res = await new AskService({ client, api }).ask({ question: 'apaga el semáforo', zone_id: 'z' });
    assert.equal(res.status, 422);
    assert.ok(!api.calls.some((c) => c[0] === 'create'));
});

test('sin OpenAI: 503 para que simulation-api use su fallback', async () => {
    const res = await new AskService({ client: null, api: fakeApi() }).ask({ question: 'q', zone_id: 'z', scenario_id: 'scn_1' });
    assert.equal(res.status, 503);
});

// ---------- Escala ciudad ----------

import { SimulationApiError } from '../libs/simulationApi.js';

const mapOf = (...edges) => ({ features: edges.map(([id, name, lanes, bus = true]) => ({ properties: { kind: 'edge', id, name, lanes, speed_kmh: 50, allows_bus_lane: bus } })) });
const intent = (o) => ({ type: 'LANE_CLOSURE', street_name: null, comuna: null, use_selected_edge: false, speed_kmh: null, reason: '', ...o });
const explain = { answer: 'ok', recommendation: null, affected_edges: ['e1'] };

test('calle en otra zona READY: cambia de zona, elige el tramo con más pistas y devuelve zone_id', async () => {
    const api = fakeApi({
        getMap: async (z) => (z === 'z' ? mapOf(['e1', 'Lota', 2]) : mapOf(['a1', 'Apoquindo', 2], ['a2', 'Apoquindo', 4], ['a3', 'Otra', 6])),
        searchStreets: async () => [{ name: 'Apoquindo', comuna: 'Las Condes', center: [-70.5, -33.4], edge_ids: ['a1', 'a2'], zone_ids: ['condes'] }],
        exploreZone: async () => assert.fail('no debe explorar'),
    });
    const client = fakeClient(intent({ street_name: 'Apoquindo', comuna: 'Las Condes' }), explain);
    const res = await new AskService({ client, api }).ask({ question: 'cierra una pista de Apoquindo en Las Condes', zone_id: 'z' });
    assert.equal(res.data.zone_id, 'condes');
    assert.equal(res.data.zone_status, 'READY');
    const created = api.calls.find((c) => c[0] === 'create')[1];
    assert.equal(created.zone_id, 'condes');
    assert.equal(created.interventions[0].params.edge_id, 'a2');
    assert.match(client.calls[1].messages[1].content, /zonaCambiada/);
});

test('calle sin zona: explora en su centro y responde BUILDING sin crear escenarios', async () => {
    let explored;
    const api = fakeApi({
        searchStreets: async () => [{ name: 'Pajaritos', comuna: 'Maipú', center: [-70.76, -33.51], edge_ids: ['p1'], zone_ids: [] }],
        exploreZone: async (b) => ((explored = b), { id: 'exp-1', name: b.name, status: 'BUILDING' }),
    });
    const res = await new AskService({ client: fakeClient(intent({ street_name: 'Pajaritos', comuna: 'Maipú' })), api }).ask({ question: 'Pajaritos en Maipú', zone_id: 'z' });
    assert.equal(res.success, true);
    assert.equal(res.data.zone_status, 'BUILDING');
    assert.equal(res.data.zone_id, 'exp-1');
    assert.match(res.data.answer, /preparando la zona Pajaritos · Maipú/);
    assert.deepEqual(explored.center, [-70.76, -33.51]);
    assert.ok(!api.calls.some((c) => c[0] === 'create'));
});

test('calle ambigua entre comunas: pregunta cuál, sin explorar ni crear', async () => {
    const api = fakeApi({
        searchStreets: async () => [
            { name: 'Los Leones', comuna: 'Providencia', center: [0, 0], edge_ids: [], zone_ids: [] },
            { name: 'Los Leones', comuna: 'Ñuñoa', center: [0, 0], edge_ids: [], zone_ids: [] },
        ],
        exploreZone: async () => assert.fail('no debe explorar'),
    });
    const res = await new AskService({ client: fakeClient(intent({ street_name: 'Los Leones' })), api }).ask({ question: 'cierra Los Leones', zone_id: 'z' });
    assert.equal(res.success, true);
    assert.match(res.data.answer, /Providencia, Ñuñoa/);
    assert.equal(res.data.scenario_id, null);
    assert.ok(!api.calls.some((c) => c[0] === 'create'));
});

test('city no disponible: degrada a la conducta de zona única (STREET_NOT_FOUND)', async () => {
    const api = fakeApi({ searchStreets: async () => { throw new SimulationApiError(503, 'CITY_NOT_AVAILABLE', 'sin ciudad'); } });
    const res = await new AskService({ client: fakeClient(intent({ street_name: 'Apoquindo' })), api }).ask({ question: 'Apoquindo', zone_id: 'z' });
    assert.equal(res.status, 422);
    assert.equal(res.error, 'STREET_NOT_FOUND');
});

test('explore con city no disponible también degrada', async () => {
    const api = fakeApi({
        searchStreets: async () => [{ name: 'Pajaritos', comuna: 'Maipú', center: [0, 0], edge_ids: [], zone_ids: [] }],
        exploreZone: async () => { throw new SimulationApiError(503, 'CITY_NOT_AVAILABLE', 'sin ciudad'); },
    });
    const res = await new AskService({ client: fakeClient(intent({ street_name: 'Pajaritos' })), api }).ask({ question: 'Pajaritos', zone_id: 'z' });
    assert.equal(res.error, 'STREET_NOT_FOUND');
});

test('timeout del run: responde con scenario_id y sin números', async () => {
    const api = fakeApi({ waitRun: async () => { throw new SimulationApiError(504, 'RUN_TIMEOUT', 'tardó'); } });
    const client = fakeClient(intent({ use_selected_edge: true }));
    const res = await new AskService({ client, api }).ask({ question: 'cierra', zone_id: 'z', selected_edge_id: 'e1' });
    assert.equal(res.success, true);
    assert.equal(res.data.scenario_id, 'scn_new');
    assert.match(res.data.answer, /sigue corriendo/);
    assert.equal(client.calls.length, 1); // no hubo paso de explicación
});

test('alternativas: solo presets de la zona efectiva', async () => {
    const asked = [];
    const api = fakeApi({
        getMap: async (z) => (z === 'z' ? mapOf(['e1', 'Lota', 2]) : mapOf(['a1', 'Apoquindo', 3])),
        searchStreets: async () => [{ name: 'Apoquindo', comuna: 'Las Condes', center: [0, 0], edge_ids: ['a1'], zone_ids: ['condes'] }],
        listScenarios: async (z) => (asked.push(z), []),
    });
    const client = fakeClient(intent({ street_name: 'Apoquindo' }), { answer: 'ok', recommendation: { text: 'x', scenario_id: 'preset_ok' }, affected_edges: [] });
    const res = await new AskService({ client, api }).ask({ question: 'Apoquindo', zone_id: 'z' });
    assert.deepEqual([...new Set(asked)], ['condes']); // nunca la zona pedida
    assert.equal(res.data.recommendation, null);
});

test('baseline de la zona aún corriendo: responde que siga esperando, sin cifras', async () => {
    const { SimulationApiError } = await import('../libs/simulationApi.js');
    const api = fakeApi({ getComparison: async () => { throw new SimulationApiError(409, 'RUN_NOT_DONE', 'Baseline sin terminar'); } });
    const client = fakeClient({ answer: 'no debería usarse', recommendation: null, affected_edges: [] });
    const res = await new AskService({ client, api }).ask({ question: '¿Qué pasa?', zone_id: 'z', scenario_id: 'scn_1' });
    assert.equal(res.success, true);
    assert.equal(res.data.scenario_id, 'scn_1');
    assert.match(res.data.answer, /sigue corriendo/);
    assert.equal(client.calls.length, 0);
});

test('comuna explícita: aunque la zona pedida tenga un tramo de borde con ese nombre, usa la zona que mejor cubre la calle', async () => {
    const api = fakeApi({
        getMap: async (z) => (z === 'z' ? mapOf(['b1', 'Apoquindo', 1], ['e1', 'Lota', 2]) : mapOf(['a2', 'Apoquindo', 4])),
        searchStreets: async () => [{ name: 'Apoquindo', comuna: 'Las Condes', center: [-70.5, -33.4], edge_ids: ['a2'], zone_ids: ['condes', 'z'] }],
        exploreZone: async () => assert.fail('no debe explorar'),
    });
    const client = fakeClient(intent({ street_name: 'Apoquindo', comuna: 'Las Condes' }), explain);
    const res = await new AskService({ client, api }).ask({ question: 'cierra una pista de Apoquindo en Las Condes', zone_id: 'z' });
    assert.equal(res.data.zone_id, 'condes');
    assert.equal(api.calls.find((c) => c[0] === 'create')[1].interventions[0].params.edge_id, 'a2');
});

test('misma pregunta otra vez: reutiliza el escenario que ya existe en vez de crear otro', async () => {
    const api = fakeApi({
        listScenarios: async () => [{ id: 'scn_prev', is_preset: false, is_baseline: false, interventions: [{ type: 'LANE_CLOSURE', summary: 'x', params: { lane_index: 0, edge_id: 'e1' } }], latest_run: { status: 'RUNNING' } }],
        getComparison: async () => comparison('scn_prev', 40),
    });
    const client = fakeClient({ type: 'LANE_CLOSURE', street_name: null, use_selected_edge: true, speed_kmh: null, reason: '' }, { answer: 'ok', recommendation: null, affected_edges: ['e1'] });
    const res = await new AskService({ client, api }).ask({ question: '¿Y si cierro esta calle?', zone_id: 'z', selected_edge_id: 'e1' });
    assert.equal(res.data.scenario_id, 'scn_prev');
    assert.ok(!api.calls.some((c) => c[0] === 'create'));
});
