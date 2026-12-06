// Test del loop del agente con un modelo falso (sin OpenAI): herramientas, límite y recomendación.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';

process.env.MOCK = '1'; // las simulaciones devuelven los mocks

const { networkService, simulationService, compareService, catalogService } = await import('../services/index.js');
const { default: AgentService } = await import('../services/agent/agent.service.js');

before(() => networkService.load());

let callId = 0;
const toolCall = (name, args) => ({ id: `c${++callId}`, type: 'function', function: { name, arguments: JSON.stringify(args) } });
const scenario = (scenarioId, interventions) => ({ scenarioId, network: 'base', demandProfile: 'punta_manana', durationSec: 3600, interventions });
const iv = (o) => ({ edgeId: null, laneId: null, speedKmh: null, tlsId: null, ...o });

// Cliente falso: devuelve en orden las llamadas a herramientas que le damos, y guarda lo que recibe.
const fakeClient = (turns) => {
    const seen = [];
    return {
        seen,
        chat: {
            completions: {
                create: async ({ messages }) => {
                    seen.push([...messages]);
                    const calls = turns.shift();
                    return { choices: [{ message: { role: 'assistant', content: null, tool_calls: calls } }] };
                },
            },
        },
    };
};

const agentWith = (client) => new AgentService({ simulationService, compareService, catalogService, client, mock: false });

test('el agente usa herramientas y devuelve la recomendación ya simulada', async () => {
    const client = fakeClient([
        [toolCall('find_street', { name: 'El Cortijo', network: 'base' })],
        [
            toolCall('run_simulation', { scenario: scenario('base', []) }),
            toolCall('run_simulation', { scenario: scenario('cierre', [iv({ type: 'CLOSE_EDGE', edgeId: '123456#2' })]) }),
        ],
        [toolCall('compare', { baseRunRef: 'run_1', proposedRunRef: 'run_2' })],
        [
            toolCall('final_answer', {
                answer: 'Cerrar sube la demora.',
                recommendation: { text: 'No cerrar.', runRef: 'run_1' },
                affectedEdges: ['777#0', 'inventada'],
                assumptions: ['Demanda sintética'],
            }),
        ],
    ]);

    const res = await agentWith(client).ask({ question: '¿Qué pasa si cierro El Cortijo?' });
    assert.equal(res.success, true);
    const r = res.data;

    assert.equal(r.answer, 'Cerrar sube la demora.');
    assert.equal(r.recommendation.scenario.scenarioId, 'base'); // la recomendación es la corrida run_1
    assert.deepEqual(r.affectedEdges, ['777#0']); // descarta IDs que no existen
    assert.equal(r.scenariosRun.length, 2);
    assert.deepEqual(r.trace.map((t) => t.tool), ['find_street', 'run_simulation', 'run_simulation', 'compare']);

    // find_street devolvió IDs reales al modelo
    const findOutput = JSON.parse(client.seen[1].at(-1).content);
    assert.deepEqual(findOutput.streets.map((s) => s.edgeId), ['123456#2', '55555#1']);
    // compare devolvió la comparación
    const compareOutput = JSON.parse(client.seen[3].at(-1).content);
    assert.ok(compareOutput.metrics.averageDelay);
});

test('una recomendación con runRef inexistente se descarta', async () => {
    const client = fakeClient([
        [toolCall('final_answer', { answer: 'x', recommendation: { text: 'inventada', runRef: 'run_9' }, affectedEdges: [], assumptions: [] })],
    ]);
    const res = await agentWith(client).ask({ question: 'hola' });
    assert.equal(res.data.recommendation, null);
});

test('respeta el límite de simulaciones y no cuenta las inválidas', async () => {
    const sims = Array.from({ length: 5 }, (_, i) => toolCall('run_simulation', { scenario: scenario(`s${i}`, []) }));
    const invalid = toolCall('run_simulation', { scenario: scenario('mala', [iv({ type: 'CLOSE_EDGE', edgeId: 'nope' })]) });
    const client = fakeClient([
        [invalid],
        sims,
        [toolCall('final_answer', { answer: 'x', recommendation: null, affectedEdges: [], assumptions: [] })],
    ]);
    const res = await agentWith(client).ask({ question: 'hola' });
    assert.equal(res.data.scenariosRun.length, 4); // AGENT_MAX_SIMULATIONS por defecto
    const errors = res.data.trace.filter((t) => t.error);
    assert.equal(errors.length, 2); // la inválida + la quinta
    assert.match(errors[0].error, /calle desconocida/);
    assert.match(errors[1].error, /Límite/);
});

test('usa el escenario base del contexto como run_0 sin volver a simularlo', async () => {
    const baseResult = { scenarioId: 'actual', metrics: { averageDelay: 85 }, edges: [] };
    const client = fakeClient([
        [toolCall('final_answer', { answer: 'x', recommendation: { text: 'ok', runRef: 'run_0' }, affectedEdges: [], assumptions: [] })],
    ]);
    const res = await agentWith(client).ask({ question: 'hola', context: { currentScenario: scenario('actual', []), baseResult } });
    assert.match(client.seen[0][1].content, /run_0/);
    assert.equal(res.data.recommendation.scenario.scenarioId, 'actual');
    assert.equal(res.data.scenariosRun.length, 0); // run_0 no se devuelve: ya lo tiene el backend
});

test('sin cliente de OpenAI → 503 AGENT_NOT_CONFIGURED', async () => {
    const res = await new AgentService({ simulationService, compareService, catalogService, client: null, mock: false }).ask({ question: 'hola' });
    assert.equal(res.status, 503);
    assert.equal(res.error, 'AGENT_NOT_CONFIGURED');
});

test('error de OpenAI → 502', async () => {
    const client = { chat: { completions: { create: async () => { throw new Error('rate limit'); } } } };
    const res = await agentWith(client).ask({ question: 'hola' });
    assert.equal(res.status, 502);
});
