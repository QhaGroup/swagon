import config from '../../config/index.js';
import openai from '../../libs/openai.js';
import networkService from '../network/network.service.js';
import { scenarioHash } from '../../utils/hash.js';

// Explica en palabras el resultado de una simulación (campo "explanation" de POST /simulate).
//
// - Sin intervenciones: describe cómo está el tránsito.
// - Con intervenciones: simula también el escenario actual (queda en caché) y explica qué cambia.
// La IA solo redacta: todos los números vienen de las simulaciones y se le pasan ya calculados.
// Si OpenAI no está configurado o falla, devuelve null: la simulación nunca falla por la explicación.

const CACHE_SIZE = 200;
const round = (n, d = 1) => (Number.isFinite(n) ? Math.round(n * 10 ** d) / 10 ** d : null);

const MOCK_TEXT = {
    base: 'En la situación actual la demora promedio es de 85 s por auto y la peor fila llega a 22 autos, en Av. El Cortijo.',
    proposed: 'Con el cierre, la demora promedio sube de 85 s a 142 s (+67 %). El tránsito se desvía por Av. Las Torres, que pasa a congestión alta.',
};

const SYSTEM_PROMPT = `Eres un analista de tránsito. Explicas en español de Chile, en 2 a 4 frases (máximo 90 palabras), el resultado de una simulación de tránsito para alguien que no es experto.
Reglas:
- Usa SOLO los números del JSON. No inventes cifras ni calles.
- Nombra las calles por su nombre, nunca por su ID.
- Si hay escenario actual para comparar: di qué cambia (demora, velocidad, filas) y hacia qué calles se va el tránsito.
- Si la demora cambia menos de 2 %, di que prácticamente no cambia (es ruido de la simulación), aunque otros números se muevan un poco.
- Si truncatedTrips > 0, aclara que esos viajes salían o llegaban a la calle cerrada y no se pueden comparar.
- No des recomendaciones; solo explica lo que pasó.
- Texto plano, sin listas ni markdown.`;

export default class ExplainService {
    constructor({ simulationService, compareService, client = openai, mock = config.mock }) {
        this.simulationService = simulationService;
        this.compareService = compareService;
        this.client = client;
        this.mock = mock;
        this.cache = new Map(); // hash del escenario → texto
    }

    // Devuelve el texto o null.
    explain = async (scenario, result) => {
        if (this.mock) return scenario.interventions.length ? MOCK_TEXT.proposed : MOCK_TEXT.base;
        if (!this.client) return null;

        const hash = scenarioHash(scenario);
        if (this.cache.has(hash)) return this.cache.get(hash);

        try {
            const facts = await this.#facts(scenario, result);
            const completion = await this.client.chat.completions.create({
                model: config.openai.model,
                temperature: 0.2,
                max_tokens: 300,
                messages: [
                    { role: 'system', content: SYSTEM_PROMPT },
                    { role: 'user', content: JSON.stringify(facts) },
                ],
            });
            const text = completion.choices[0]?.message?.content?.trim() || null;
            if (text) this.#store(hash, text);
            return text;
        } catch (error) {
            console.error('⚠️  Explicación - Error con OpenAI:', error.message);
            return null;
        }
    };

    // Datos ya calculados que la IA tiene que contar.
    #facts = async (scenario, result) => {
        const zone = networkService.getZone(scenario.zone);
        const profile = networkService.getDemandProfile(scenario.zone, scenario.demandProfile);
        const facts = {
            zone: zone.label,
            horario: profile?.label || scenario.demandProfile,
            intervenciones: scenario.interventions.map((it) => this.#describe(scenario, it)),
        };

        if (!scenario.interventions.length) {
            facts.situacionActual = {
                metrics: result.metrics,
                callesMasCongestionadas: [...result.edges]
                    .filter((e) => e.level === 'HIGH' || e.level === 'MEDIUM')
                    .sort((a, b) => b.maxQueue - a.maxQueue)
                    .slice(0, 5)
                    .map(({ name, speedKmh, maxQueue, level }) => ({ name, speedKmh, maxQueue, level })),
            };
            return facts;
        }

        const base = await this.simulationService.simulateValid({ ...scenario, scenarioId: 'actual', interventions: [] });
        if (!base.success) {
            facts.conIntervencion = { metrics: result.metrics };
            return facts;
        }
        const cmp = this.compareService.compare(base.data, result, { limit: 8 });
        facts.comparacion = {
            metrics: Object.fromEntries(
                Object.entries(cmp.metrics).map(([k, m]) => [k, { actual: m.base, conIntervencion: m.proposed, deltaPct: round(m.deltaPct) }])
            ),
            resumen: cmp.summary,
            callesMasAfectadas: cmp.edges.map((e) => ({
                name: e.name,
                flujo: [e.flowBase, e.flowProposed],
                velocidadKmh: [e.speedBaseKmh, e.speedProposedKmh],
                filaMaxima: [e.maxQueueBase, e.maxQueueProposed],
                nivel: [e.levelBase, e.levelProposed],
            })),
        };
        return facts;
    };

    // "Cierre de Avenida Providencia (desde Los Leones hasta Holanda)" en vez de "CLOSE_EDGE 23350525#0".
    #describe = (scenario, it) => {
        const edgeOf = (id) => networkService.getEdge(scenario.zone, scenario.network, id);
        const where = (edge) => {
            if (!edge) return 'calle desconocida';
            const from = edge.fromStreets?.[0];
            const to = edge.toStreets?.[0];
            return `${edge.name || 'calle sin nombre'}${from && to ? ` (desde ${from} hasta ${to})` : ''}`;
        };
        switch (it.type) {
            case 'CLOSE_EDGE':
                return `Cierre total de ${where(edgeOf(it.edgeId))}`;
            case 'CLOSE_LANE': {
                const lane = networkService.getLane(scenario.zone, scenario.network, it.laneId);
                return `Cierre de una pista de ${where(edgeOf(lane?.edgeId))}`;
            }
            case 'SPEED_LIMIT':
                return `Velocidad máxima de ${it.speedKmh} km/h en ${where(edgeOf(it.edgeId))}`;
            case 'TLS_OFF': {
                const tls = networkService.getZone(scenario.zone).trafficLights?.find((t) => t.tlsId === it.tlsId);
                return `Semáforo apagado en ${tls?.label || 'un cruce'}`;
            }
            default:
                return it.type;
        }
    };

    #store = (hash, text) => {
        this.cache.set(hash, text);
        if (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value);
    };
}
