import fs from 'fs';
import path from 'path';

import config from '../../config/index.js';
import openai from '../../libs/openai.js';
import networkService from '../network/network.service.js';
import { validateScenario } from '../../validators/scenario.validator.js';
import { validateAgentRequest } from '../../validators/agent.validator.js';
import { buildSystemPrompt } from './agent.prompt.js';
import { AGENT_TOOLS, cleanInterventions, summarizeRun } from './agent.tools.js';
import { ok, fail } from '../../utils/response.js';

// Agente analista: usa el simulador como herramienta. Decide qué simular, interpreta y recomienda.
//
// Garantías que pone el código (no solo el prompt):
//  - Solo simula escenarios válidos (mismo validador que /simulate).
//  - Tiene un máximo de simulaciones por pregunta.
//  - La respuesta final es una herramienta con esquema estricto (final_answer).
//  - La recomendación apunta a una corrida que YA hizo (runRef): no puede recomendar algo sin simularlo.

const MAX_TURNS = 12;

export default class AgentService {
    // client y mock se pueden inyectar (tests); por defecto, el cliente compartido y MOCK del .env.
    constructor({ simulationService, compareService, catalogService, client = openai, mock = config.mock }) {
        this.simulationService = simulationService;
        this.compareService = compareService;
        this.catalogService = catalogService;
        this.client = client;
        this.mock = mock;
    }

    // POST /agent  { question, context?: { currentScenario, baseResult } }
    ask = async (body) => {
        const validation = validateAgentRequest(body);
        if (!validation.success) return validation;
        const { question, context } = validation.data;
        const zone = networkService.getZone(validation.data.zone);
        if (!zone) return fail(400, 'UNKNOWN_ID', `Zona desconocida: ${validation.data.zone}`);

        if (this.mock) {
            return ok(JSON.parse(fs.readFileSync(path.join(config.paths.mocks, 'agent.response.json'), 'utf8')));
        }
        if (!this.client) return fail(503, 'AGENT_NOT_CONFIGURED', 'Falta OPENAI_API_KEY');

        const session = { zone: zone.id, runs: new Map(), simulations: 0, toolCalls: [] };
        const contextNote = this.#loadContext(context, session);

        const messages = [
            { role: 'system', content: buildSystemPrompt(zone) },
            { role: 'user', content: contextNote ? `${question}\n\n${contextNote}` : question },
        ];

        try {
            for (let turn = 0; turn < MAX_TURNS; turn++) {
                const completion = await this.client.chat.completions.create({
                    model: config.openai.model,
                    messages,
                    tools: AGENT_TOOLS,
                    tool_choice: 'required',
                });

                const message = completion.choices[0].message;
                messages.push(message);
                const calls = message.tool_calls || [];

                const final = calls.find((c) => c.function.name === 'final_answer');
                if (final) return ok(this.#buildResponse(JSON.parse(final.function.arguments), session));

                const outputs = await Promise.all(calls.map((call) => this.#runTool(call, session)));
                calls.forEach((call, i) => messages.push({ role: 'tool', tool_call_id: call.id, content: JSON.stringify(outputs[i]) }));
            }
        } catch (error) {
            console.error('❌ Agente - Error con OpenAI:', error.message);
            return fail(502, 'AGENT_UPSTREAM_ERROR', `Error al consultar OpenAI: ${error.message}`);
        }

        return fail(504, 'AGENT_TIMEOUT', `El agente no llegó a una respuesta en ${MAX_TURNS} turnos`);
    };

    // Si el backend manda el escenario actual y su resultado, el agente lo usa como run_0 sin volver a simularlo.
    #loadContext = ({ currentScenario, baseResult } = {}, session) => {
        if (!currentScenario || !baseResult?.metrics) return '';
        const validation = validateScenario({ zone: session.zone, ...currentScenario });
        if (!validation.success || validation.data.zone !== session.zone) return '';
        const scenario = validation.data;
        this.simulationService.remember(scenario, baseResult);
        session.runs.set('run_0', { scenario, result: baseResult, fromContext: true });
        return `Contexto: el escenario actual ya está simulado como runRef "run_0" (red ${scenario.network}, perfil ${scenario.demandProfile}, ${scenario.interventions.length} intervenciones).`;
    };

    #runTool = async (call, session) => {
        const name = call.function.name;
        let args;
        try {
            args = JSON.parse(call.function.arguments || '{}');
        } catch {
            return { error: 'Argumentos inválidos (no es JSON)' };
        }
        const started = Date.now();
        const output = await this.#dispatch(name, args, session).catch((error) => ({ error: error.message }));
        session.toolCalls.push({ tool: name, args, ms: Date.now() - started, error: output.error });
        return output;
    };

    #dispatch = async (name, args, session) => {
        switch (name) {
            case 'get_catalog':
                return this.catalogService.getCatalog().data;

            case 'find_street': {
                const network = args.network || networkService.defaultNetworkId(session.zone);
                const streets = networkService.searchStreets(session.zone, network, args.name, 30, args.crossStreet);
                return streets.length ? { streets } : { streets: [], note: 'Sin coincidencias; prueba con otra parte del nombre.' };
            }

            case 'run_simulation': {
                if (session.simulations >= config.openai.maxSimulations) {
                    return { error: `Límite de ${config.openai.maxSimulations} simulaciones alcanzado. Responde con lo que ya tienes.` };
                }
                const validation = validateScenario({
                    ...args.scenario,
                    zone: args.scenario?.zone || session.zone,
                    interventions: cleanInterventions(args.scenario?.interventions),
                });
                if (!validation.success) return { error: validation.message }; // un escenario inválido no gasta simulación
                // El runRef se reserva ANTES del await: el modelo puede pedir varias simulaciones en paralelo.
                const runRef = `run_${++session.simulations}`;
                const response = await this.simulationService.simulateValid(validation.data);
                if (!response.success) return { error: response.message };
                session.runs.set(runRef, { scenario: validation.data, result: response.data });
                return summarizeRun(runRef, validation.data, response.data);
            }

            case 'compare': {
                const base = session.runs.get(args.baseRunRef);
                const proposed = session.runs.get(args.proposedRunRef);
                if (!base || !proposed) return { error: `runRef desconocido. Disponibles: ${[...session.runs.keys()].join(', ')}` };
                return this.compareService.compare(base.result, proposed.result, { limit: 10 });
            }

            default:
                return { error: `Herramienta desconocida: ${name}` };
        }
    };

    #buildResponse = (final, session) => {
        const rec = final.recommendation && session.runs.get(final.recommendation.runRef);
        const isKnownEdge = (id) => [...session.runs.values()].some((r) => networkService.getEdge(r.scenario.zone, r.scenario.network, id));

        return {
            zone: session.zone,
            answer: final.answer,
            recommendation: rec ? { text: final.recommendation.text, scenario: rec.scenario } : null,
            affectedEdges: [...new Set(final.affectedEdges || [])].filter(isKnownEdge),
            assumptions: final.assumptions || [],
            // El backend guarda estas corridas. No incluye run_0, que ya venía del backend.
            scenariosRun: [...session.runs.values()].filter((r) => !r.fromContext).map(({ scenario, result }) => ({ scenario, result })),
            trace: session.toolCalls,
        };
    };
}
