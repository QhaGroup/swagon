// Explicación en palabras de POST /simulate, con un cliente de OpenAI falso (sin red).
import { test } from 'node:test';
import assert from 'node:assert/strict';

process.env.MOCK = '1'; // las simulaciones devuelven los mocks

const { networkService, simulationService, compareService } = await import('../services/index.js');
const { default: ExplainService } = await import('../services/explain/explain.service.js');
const { validateScenario } = await import('../validators/scenario.validator.js');

await networkService.load();

const fakeClient = (reply) => {
    const calls = [];
    return {
        calls,
        chat: { completions: { create: async (req) => { calls.push(req); if (reply instanceof Error) throw reply; return { choices: [{ message: { content: reply } }] }; } } },
    };
};

const scenarioOf = (body) => validateScenario(body).data;
const run = async (scenario) => (await simulationService.simulateValid(scenario)).data;

test('con intervención: compara contra el escenario actual y usa nombres de calles', async () => {
    const client = fakeClient('  La demora sube 67 %.  ');
    const svc = new ExplainService({ simulationService, compareService, client, mock: false });
    const scenario = scenarioOf({ scenarioId: 'cierre', interventions: [{ type: 'CLOSE_EDGE', edgeId: '123456#2' }] });

    const text = await svc.explain(scenario, await run(scenario));
    assert.equal(text, 'La demora sube 67 %.');

    const facts = JSON.parse(client.calls[0].messages[1].content);
    assert.match(facts.intervenciones[0], /Cierre total de Av\. El Cortijo/);
    assert.equal(facts.comparacion.metrics.averageDelay.actual, 85);
    assert.equal(facts.comparacion.metrics.averageDelay.conIntervencion, 142.3);
    assert.ok(facts.comparacion.callesMasAfectadas.length > 0);
    assert.ok(!JSON.stringify(facts.comparacion.callesMasAfectadas).includes('123456#2'), 'sin IDs internos');
});

test('sin intervenciones: describe la situación actual', async () => {
    const client = fakeClient('Tránsito normal.');
    const svc = new ExplainService({ simulationService, compareService, client, mock: false });
    const scenario = scenarioOf({ scenarioId: 'actual', interventions: [] });
    await svc.explain(scenario, await run(scenario));
    const facts = JSON.parse(client.calls[0].messages[1].content);
    assert.ok(facts.situacionActual.metrics);
    assert.equal(facts.comparacion, undefined);
});

test('mismo escenario dos veces: una sola llamada a OpenAI (caché)', async () => {
    const client = fakeClient('Texto.');
    const svc = new ExplainService({ simulationService, compareService, client, mock: false });
    const scenario = scenarioOf({ scenarioId: 'x', interventions: [{ type: 'SPEED_LIMIT', edgeId: '777#0', speedKmh: 30 }] });
    const result = await run(scenario);
    await svc.explain(scenario, result);
    await svc.explain({ ...scenario, scenarioId: 'otro-nombre' }, result);
    assert.equal(client.calls.length, 1);
});

test('si OpenAI falla o no está configurado → null (la simulación no falla)', async () => {
    const scenario = scenarioOf({ scenarioId: 'f', interventions: [] });
    const result = await run(scenario);
    assert.equal(await new ExplainService({ simulationService, compareService, client: fakeClient(new Error('caído')), mock: false }).explain(scenario, result), null);
    assert.equal(await new ExplainService({ simulationService, compareService, client: null, mock: false }).explain(scenario, result), null);
});
