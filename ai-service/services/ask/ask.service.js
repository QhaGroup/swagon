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
- Nombra las calles y comunas por su nombre, nunca por su ID.
- Si el JSON trae zonaCambiada, aclara en una frase que se evaluó en esa zona.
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
Usa la calle seleccionada en el mapa si existe y la pregunta no nombra otra.
Si la pregunta nombra una calle, devuélvela en "street_name" sin el tipo de vía ("Apoquindo", "Pajaritos", "Vicuña Mackenna"); si coincide con una de la lista "calles" de la zona actual, usa su nombre EXACTO. Si la calle no está en esa lista, igual devuelve el nombre que dijo el usuario: se buscará en toda la ciudad.
Si menciona una comuna ("en Las Condes", "de Maipú", "frente a la plaza de Ñuñoa") devuélvela en "comuna" con su nombre oficial; si no hay, null. No inventes la comuna ni la calle.
Si la pregunta pide algo fuera del catálogo (semáforos, cerrar la calle completa, construir), responde type = null y explica por qué en "reason" (español de Chile).
Responde SOLO un JSON: {"type": "LANE_CLOSURE"|"BUS_LANE"|"SPEED_LIMIT"|null, "street_name": string|null, "comuna": string|null, "use_selected_edge": boolean, "speed_kmh": number|null, "reason": string}`;

const RUN_WAIT_MS = 180_000; // bajo el timeout de simulation-api (APP_AI_TIMEOUT_S = 200 s)
const norm = (s) =>
    String(s || '')
        .normalize('NFD')
        .replace(/[\u0300-\u036f]/g, '')
        .toLowerCase()
        .replace(/^(avenida|avda|av|calle|pasaje|camino)\.?\s+/, '')
        .trim();
const CITY_UNAVAILABLE = (e) => e instanceof SimulationApiError && (e.code === 'CITY_NOT_AVAILABLE' || e.status === 404 || e.status === 501);

export default class AskService {
    constructor({ client = openai, api = new SimulationApi(), model = config.openai.model, runWaitMs = RUN_WAIT_MS } = {}) {
        this.runWaitMs = runWaitMs;
        this.client = client;
        this.api = api;
        this.model = model;
    }

    ask = async ({ question, zone_id: zoneId, selected_edge_id: selectedEdgeId = null, scenario_id: scenarioId = null }) => {
        // Sin OpenAI respondemos 503: simulation-api usa su resumen determinista (source = fallback).
        if (!this.client) return fail(503, 'AGENT_NOT_CONFIGURED', 'Falta OPENAI_API_KEY en ai-service');
        try {
            let id = scenarioId;
            let effectiveZone = zoneId;
            let moved = null; // { street, comuna } si la IA cambió de zona
            if (!id) {
                const created = await this.#createFromQuestion(question, zoneId, selectedEdgeId);
                if (!created.success) return created;
                if (created.data.done) return ok(created.data.done); // aclaración, zona en construcción o run en curso
                ({ scenarioId: id, zoneId: effectiveZone, moved } = created.data);
            }
            let comparison;
            try {
                comparison = await this.api.getComparison(id);
            } catch (e) {
                // Zona recién creada: el baseline puede seguir corriendo aunque el run propuesto ya terminó.
                if (e instanceof SimulationApiError && e.code === 'RUN_NOT_DONE') {
                    return ok(this.#done('La simulación de la situación actual de esta zona sigue corriendo. Pregunta de nuevo en un momento y te doy el resultado.', {
                        scenario_id: id,
                        ...(effectiveZone !== zoneId ? { zone_id: effectiveZone, zone_status: 'READY' } : {}),
                    }).data.done);
                }
                throw e;
            }
            const alternatives = await this.#alternatives(effectiveZone, id);
            const facts = this.#facts(question, comparison, alternatives, moved);
            const out = await this.#json(EXPLAIN_PROMPT, facts, 600);
            const data = this.#validate(out, id, comparison, alternatives);
            if (effectiveZone !== zoneId) Object.assign(data, { zone_id: effectiveZone, zone_status: 'READY' });
            return ok(data);
        } catch (error) {
            if (error instanceof SimulationApiError) return fail(error.status >= 500 ? 502 : error.status, error.code, error.message);
            console.error('⚠️  Ask - Error:', error.message);
            return fail(502, 'AGENT_UPSTREAM_ERROR', error.message);
        }
    };

    // ---------- Pregunta → escenario en simulation-api ----------

    // Respuesta que no corre simulación: aclaración, zona en construcción o run que sigue corriendo.
    #done = (answer, extra = {}) => ({ success: true, data: { done: { answer, scenario_id: null, recommendation: null, affected_edges: [], assumptions: [], zone_id: null, zone_status: null, ...extra } } });

    #mapEdges = async (zoneId) => {
        const map = await this.api.getMap(zoneId);
        return map.features.filter((f) => f.properties.kind === 'edge').map((f) => f.properties);
    };

    // El tramo con más pistas (y que admita pista bus si corresponde).
    #pick = (edges, type) => edges.filter((e) => type !== 'BUS_LANE' || e.allows_bus_lane).sort((a, b) => b.lanes - a.lanes)[0];

    #createFromQuestion = async (question, zoneId, selectedEdgeId) => {
        let edges = [];
        try {
            edges = await this.#mapEdges(zoneId);
        } catch (e) {
            // La zona pedida puede estar en construcción: igual se puede nombrar una calle de otra zona.
            if (!(e instanceof SimulationApiError) || ![404, 409, 423, 425].includes(e.status)) throw e;
        }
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

        // La calle: la seleccionada, o el tramo con más pistas de la calle nombrada en la zona pedida.
        let edge = intent.use_selected_edge || !intent.street_name ? selected : null;
        let effectiveZone = zoneId;
        let moved = null;
        if (!edge && intent.street_name) {
            const local = this.#pick(edges.filter((e) => norm(e.name) === norm(intent.street_name)), intent.type);
            // Con comuna explícita se busca en la ciudad aunque la zona pedida tenga un tramo con ese nombre:
            // puede ser un tramo de borde, o la misma calle en otra comuna.
            if (local && !intent.comuna) edge = local;
            else {
                const found = await this.#findElsewhere(intent, zoneId);
                if (found.response) return found.response;
                if (found.edge) ({ edge, zoneId: effectiveZone, moved } = found);
                else if (local) edge = local;
            }
        }
        if (!edge) {
            if (!edges.length) return this.#zoneNotReady(zoneId);
            return fail(422, 'STREET_NOT_FOUND', intent.street_name ? `No encontré la calle «${intent.street_name}» en la zona ni en el índice de la ciudad` : 'Selecciona una calle en el mapa o nómbrala en la pregunta');
        }

        const intervention = {
            LANE_CLOSURE: { type: 'LANE_CLOSURE', params: { edge_id: edge.id, lane_index: 0 } },
            BUS_LANE: { type: 'BUS_LANE', params: { edge_id: edge.id, lane_index: 0 } },
            SPEED_LIMIT: { type: 'SPEED_LIMIT', params: { edge_ids: [edge.id], speed_kmh: Math.min(120, Math.max(10, Math.round(intent.speed_kmh || 30))) } },
        }[intent.type];
        if (!intervention) return fail(422, 'QUESTION_NOT_SUPPORTED', `Intervención no soportada: ${intent.type}`);

        // Si ya existe un escenario con la misma intervención en la zona (p. ej. «pregunta de nuevo»), se reutiliza:
        // simulation-api devuelve su run en curso o terminado en vez de simular otra vez.
        const scenario = (await this.#sameScenario(effectiveZone, intervention)) || (await this.api.createScenario({ zone_id: effectiveZone, name: `Asistente: ${question.slice(0, 80)}`, interventions: [intervention] }));
        const run = await this.api.startRun(scenario.id);
        try {
            await this.api.waitRun(run.id, { timeoutMs: this.runWaitMs });
        } catch (e) {
            if (e instanceof SimulationApiError && e.code === 'RUN_TIMEOUT') {
                return this.#done('La simulación sigue corriendo y aún no tengo resultados. Pregunta de nuevo en un momento y la reviso.', {
                    scenario_id: scenario.id,
                    ...(effectiveZone !== zoneId ? { zone_id: effectiveZone, zone_status: 'READY' } : {}),
                });
            }
            throw e;
        }
        return ok({ scenarioId: scenario.id, zoneId: effectiveZone, moved });
    };

    #sameScenario = async (zoneId, intervention) => {
        const key = (i) => JSON.stringify([i.type, Object.entries(i.params).sort()]);
        try {
            const list = await this.api.listScenarios(zoneId);
            return list.find((s) => !s.is_preset && !s.is_baseline && s.interventions?.length === 1 && key(s.interventions[0]) === key(intervention)) || null;
        } catch {
            return null;
        }
    };

    #zoneNotReady = async (zoneId) => {
        try {
            const zone = await this.api.getZone?.(zoneId);
            if (zone?.status === 'BUILDING') return this.#done(`La zona «${zone.name}» todavía se está preparando (~2–3 min). Vuelve a preguntar en un momento.`, { zone_id: zone.id, zone_status: 'BUILDING' });
        } catch {
            /* se cae al error genérico */
        }
        return fail(422, 'STREET_NOT_FOUND', 'Selecciona una calle en el mapa o nómbrala en la pregunta');
    };

    // Calle que no está en la zona pedida: índice de calles de la ciudad → zona READY, aclaración o zona nueva.
    #findElsewhere = async (intent, zoneId) => {
        let results;
        try {
            results = await this.api.searchStreets({ q: intent.street_name, comuna: intent.comuna || undefined, limit: 10 });
        } catch (e) {
            if (CITY_UNAVAILABLE(e)) return {}; // sin red ciudad: conducta de zona única
            throw e;
        }
        results = Array.isArray(results) ? results : results?.results || [];
        if (intent.comuna) {
            const byComuna = results.filter((r) => norm(r.comuna) === norm(intent.comuna));
            if (byComuna.length) results = byComuna;
        }
        const exact = results.filter((r) => norm(r.name) === norm(intent.street_name));
        const candidates = exact.length ? exact : results;
        if (!candidates.length) return {};

        const comunas = [...new Set(candidates.map((r) => r.comuna).filter(Boolean))];
        if (comunas.length > 1 && !intent.comuna) {
            const lista = comunas.slice(0, 5).join(', ');
            return { response: this.#done(`Hay más de una «${intent.street_name}» en Santiago: ${lista}. ¿En cuál comuna quieres evaluarla?`) };
        }
        const street = candidates[0];
        const ready = street.zone_ids || [];
        if (ready.length) {
            const target = ready[0]; // el backend las ordena por cuántos tramos de la calle contienen
            const edges = await this.#mapEdges(target);
            const ids = new Set(street.edge_ids || []);
            let own = edges.filter((e) => ids.has(e.id));
            if (!own.length) own = edges.filter((e) => norm(e.name) === norm(street.name));
            const edge = this.#pick(own, intent.type);
            if (!edge) return { response: fail(422, 'STREET_NOT_FOUND', `La calle «${street.name}» no admite ${intent.type === 'BUS_LANE' ? 'pista exclusiva para buses' : 'esa intervención'} en la zona disponible`) };
            return { edge, zoneId: target, moved: target === zoneId ? null : { street: street.name, comuna: street.comuna } };
        }

        const name = `${street.name} · ${street.comuna}`;
        let zone;
        try {
            zone = await this.api.exploreZone({ center: street.center, name });
        } catch (e) {
            if (CITY_UNAVAILABLE(e) && e.code === 'CITY_NOT_AVAILABLE') return {};
            throw e;
        }
        if (zone.status === 'READY') {
            const edge = this.#pick((await this.#mapEdges(zone.id)).filter((e) => norm(e.name) === norm(street.name)), intent.type);
            if (edge) return { edge, zoneId: zone.id, moved: { street: street.name, comuna: street.comuna } };
        }
        return { response: this.#done(`Estoy preparando la zona ${zone.name || name} (~2–3 min). Vuelve a preguntar en un momento.`, { zone_id: zone.id, zone_status: 'BUILDING' }) };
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

    #facts = (question, c, alternatives, moved = null) => {
        const ta = c.trip_analysis;
        return {
            pregunta: question,
            ...(moved ? { zonaCambiada: `Se evaluó en una zona alrededor de ${moved.street} (${moved.comuna}), distinta a la que el usuario tenía abierta` } : {}),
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

        return { answer, scenario_id: scenarioId, recommendation, affected_edges: affected, assumptions: [], zone_id: null, zone_status: null };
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
