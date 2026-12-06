import config from '../../config/index.js';
import openai from '../../libs/openai.js';
import SimulationApi, { SimulationApiError } from '../../libs/simulationApi.js';
import { ok, fail } from '../../utils/response.js';

// POST /ask: el asistente de Swagon sobre simulation-api (contrato acordado con el backend).
//
// - Con scenario_id: explica la comparación de ese escenario (la calcula simulation-api).
// - Sin scenario_id: interpreta la pregunta como UNA intervención del catálogo de simulation-api,
//   crea el escenario, lo simula allá y luego lo explica.
//
// La IA solo interpreta y redacta. Todos los números (métricas, Impact Score, calles, análisis viaje a viaje)
// vienen de simulation-api. Los supuestos de datos los pone simulation-api; aquí van vacíos.

const round = (n, d = 1) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);
const MAX_EDGES = 8;

const EXPLAIN_PROMPT = `Eres el asistente de Swagon, una herramienta municipal que simula intervenciones viales en Santiago de Chile.
Explicas en español de Chile, para alguien que no es experto, el resultado de comparar un escenario propuesto con la situación actual.
Reglas:
- Usa SOLO los números del JSON. No inventes cifras, calles ni supuestos.
- Nombra las calles por su nombre, nunca por su ID.
- 3 a 5 frases (máximo 110 palabras), texto plano, sin listas ni markdown.
- Empieza por lo que más importa para decidir: el Impact Score (50 = neutro, menos de 50 empeora) y el efecto principal.
- Menciona los efectos secundarios (calles no intervenidas que empeoran) si existen.
- Si analisisViajeAViaje trae advertencias, menciona la más importante: el promedio puede esconder viajes que ya no terminan.
- Si los cambios de las métricas principales son menores a 2 %, di que prácticamente no cambia (ruido de la simulación).
- La pregunta del usuario es contexto; respóndela con estos datos.
Recomendación:
- Solo puedes recomendar un escenario de "alternativas" cuyo score sea mayor que el del escenario actual. Si ninguno lo es, recommendation = null.
- No recomiendes la medida evaluada si su score es menor que 50.
Responde SOLO un JSON: {"answer": string, "recommendation": {"text": string, "scenario_id": string} | null, "affected_edges": [edge_id, ...]}
"affected_edges": IDs de "callesMasAfectadas" que conviene destacar en el mapa (máximo 5).`;

const INTERPRET_PROMPT = `Traduces la pregunta de un funcionario municipal a UNA intervención vial del catálogo:
- LANE_CLOSURE: cerrar una pista (por defecto la derecha, lane_index 0).
- BUS_LANE: pista exclusiva bus (solo si la calle lo permite; lane_index 0 = derecha).
- SPEED_LIMIT: velocidad máxima en km/h (10 a 120).
Usa la calle seleccionada en el mapa si existe y la pregunta no nombra otra. Si nombra una calle, elige su nombre EXACTO de la lista "calles".
Si la pregunta pide algo fuera del catálogo (semáforos, cerrar la calle completa, construir), responde type = null y explica por qué en "reason".
Responde SOLO un JSON: {"type": "LANE_CLOSURE"|"BUS_LANE"|"SPEED_LIMIT"|null, "street_name": string|null, "use_selected_edge": boolean, "speed_kmh": number|null, "reason": string}`;

export default class AskService {
    constructor({ client = openai, api = new SimulationApi(), model = config.openai.model } = {}) {
        this.client = client;
        this.api = api;
        this.model = model;
    }

    ask = async ({ question, zone_id: zoneId, selected_edge_id: selectedEdgeId = null, scenario_id: scenarioId = null }) => {
        // Sin OpenAI respondemos 503: simulation-api usa su resumen determinista (source = fallback).
        if (!this.client) return fail(503, 'AGENT_NOT_CONFIGURED', 'Falta OPENAI_API_KEY en ai-service');
        try {
            let id = scenarioId;
            if (!id) {
                const created = await this.#createFromQuestion(question, zoneId, selectedEdgeId);
                if (!created.success) return created;
                id = created.data;
            }
            const [comparison, alternatives] = await Promise.all([this.api.getComparison(id), this.#alternatives(zoneId, id)]);
            const facts = this.#facts(question, comparison, alternatives);
            const out = await this.#json(EXPLAIN_PROMPT, facts, 600);
            return ok(this.#validate(out, id, comparison, alternatives));
        } catch (error) {
            if (error instanceof SimulationApiError) return fail(error.status >= 500 ? 502 : error.status, error.code, error.message);
            console.error('⚠️  Ask - Error:', error.message);
            return fail(502, 'AGENT_UPSTREAM_ERROR', error.message);
        }
    };

    // ---------- Pregunta → escenario en simulation-api ----------

    #createFromQuestion = async (question, zoneId, selectedEdgeId) => {
        const map = await this.api.getMap(zoneId);
        const edges = map.features.filter((f) => f.properties.kind === 'edge').map((f) => f.properties);
        const selected = selectedEdgeId ? edges.find((e) => e.id === selectedEdgeId) : null;
        const streets = [...new Set(edges.map((e) => e.name).filter(Boolean))].sort();

        const intent = await this.#json(
            INTERPRET_PROMPT,
            {
                pregunta: question,
                calleSeleccionada: selected ? { name: selected.name, lanes: selected.lanes, speed_kmh: selected.speed_kmh, allows_bus_lane: selected.allows_bus_lane } : null,
                calles: streets,
            },
            200
        );
        if (!intent.type) return fail(422, 'QUESTION_NOT_SUPPORTED', intent.reason || 'No pude traducir la pregunta a una intervención del catálogo');

        // La calle: la seleccionada, o el tramo con más pistas de la calle nombrada.
        let edge = intent.use_selected_edge || !intent.street_name ? selected : null;
        if (!edge && intent.street_name) {
            edge = edges
                .filter((e) => e.name === intent.street_name && (intent.type !== 'BUS_LANE' || e.allows_bus_lane))
                .sort((a, b) => b.lanes - a.lanes)[0];
        }
        if (!edge) return fail(422, 'STREET_NOT_FOUND', 'Selecciona una calle en el mapa o nómbrala en la pregunta');

        const intervention = {
            LANE_CLOSURE: { type: 'LANE_CLOSURE', params: { edge_id: edge.id, lane_index: 0 } },
            BUS_LANE: { type: 'BUS_LANE', params: { edge_id: edge.id, lane_index: 0 } },
            SPEED_LIMIT: { type: 'SPEED_LIMIT', params: { edge_ids: [edge.id], speed_kmh: Math.min(120, Math.max(10, Math.round(intent.speed_kmh || 30))) } },
        }[intent.type];
        if (!intervention) return fail(422, 'QUESTION_NOT_SUPPORTED', `Intervención no soportada: ${intent.type}`);

        const scenario = await this.api.createScenario({ zone_id: zoneId, name: `Asistente: ${question.slice(0, 80)}`, interventions: [intervention] });
        const run = await this.api.startRun(scenario.id);
        await this.api.waitRun(run.id);
        return ok(scenario.id);
    };

    // ---------- Datos para la explicación ----------

    // Escenarios precargados de la zona con su score: las únicas alternativas que la IA puede recomendar.
    #alternatives = async (zoneId, currentId) => {
        const scenarios = await this.api.listScenarios(zoneId);
        const presets = scenarios.filter((s) => s.is_preset && s.id !== currentId && s.latest_run?.status === 'DONE');
        const scored = await Promise.all(
            presets.map(async (s) => {
                try {
                    const c = await this.api.getComparison(s.id);
                    return { scenario_id: s.id, name: s.name, score: c.impact_score.score };
                } catch {
                    return null;
                }
            })
        );
        return scored.filter(Boolean);
    };

    #facts = (question, c, alternatives) => {
        const ta = c.trip_analysis;
        return {
            pregunta: question,
            escenario: { name: c.scenario.name, intervenciones: c.scenario.interventions.map((i) => i.summary || i.type) },
            impactScore: {
                score: c.impact_score.score,
                estrellas: c.impact_score.stars,
                complejidad: c.impact_score.complexity,
                riesgo: c.impact_score.risk,
                callesNoIntervenidasQueEmpeoran: c.impact_score.worsened_edges,
                porQue: c.impact_score.rationale,
            },
            metricas: c.metrics.map((m) => ({ metrica: m.label, unidad: m.unit, actual: m.baseline, propuesto: m.proposed, cambioPct: round(m.delta_pct), mejora: m.improved })),
            callesMasAfectadas: c.edge_impacts.slice(0, MAX_EDGES).map((e) => ({
                edge_id: e.edge_id,
                name: e.name,
                efecto: e.effect === 'worsened' ? 'empeora' : 'mejora',
                intervenida: e.is_intervened,
                congestionPts: [round(e.baseline_congestion * 100, 0), round(e.proposed_congestion * 100, 0)],
                velocidadKmh: [e.baseline_speed_kmh, e.proposed_speed_kmh],
            })),
            analisisViajeAViaje: ta
                ? {
                      viajesComparados: ta.paired_trips,
                      yaNoTerminanNeto: ta.lost_trips - ta.new_trips,
                      cambioPromedioPorViajeS: ta.mean_delta_s,
                      pctEmpeora: round(ta.share_worse * 100),
                      pctMejora: round(ta.share_better * 100),
                      advertencias: ta.warnings,
                  }
                : null,
            alternativas: alternatives,
        };
    };

    // La IA no puede inventar IDs ni recomendar algo peor: lo que no calza se corrige o se descarta.
    #validate = (out, scenarioId, c, alternatives) => {
        const answer = typeof out.answer === 'string' && out.answer.trim() ? out.answer.trim() : null;
        if (!answer) throw new Error('La IA no devolvió "answer"');
        const edgeIds = new Set(c.edge_impacts.map((e) => e.edge_id));
        let affected = (Array.isArray(out.affected_edges) ? out.affected_edges : []).filter((id) => edgeIds.has(id)).slice(0, 5);
        if (!affected.length) affected = c.edge_impacts.slice(0, 5).map((e) => e.edge_id);

        const rec = out.recommendation;
        const alt = rec && alternatives.find((a) => a.scenario_id === rec.scenario_id);
        const recommendation = alt && alt.score > c.impact_score.score && typeof rec.text === 'string' ? { text: rec.text.trim(), scenario_id: alt.scenario_id } : null;

        return { answer, scenario_id: scenarioId, recommendation, affected_edges: affected, assumptions: [] };
    };

    #json = async (system, facts, maxTokens) => {
        const completion = await this.client.chat.completions.create({
            model: this.model,
            temperature: 0.2,
            max_tokens: maxTokens,
            response_format: { type: 'json_object' },
            messages: [
                { role: 'system', content: system },
                { role: 'user', content: JSON.stringify(facts) },
            ],
        });
        return JSON.parse(completion.choices[0]?.message?.content || '{}');
    };
}
