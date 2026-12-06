import { INTERVENTION_TYPES } from '../../config/catalog.js';

// Herramientas que el modelo puede llamar (function calling, esquema estricto).
// Con strict: true, OpenAI exige que todos los campos estén en "required"; los opcionales se declaran nullable.

const nullable = (type) => ({ type: [type, 'null'] });

const fn = (name, description, parameters) => ({
    type: 'function',
    function: { name, description, strict: true, parameters: { additionalProperties: false, ...parameters } },
});

const scenarioSchema = {
    type: 'object',
    additionalProperties: false,
    // Sin durationSec: el agente siempre simula la duración estándar (1 hora), para que todo sea comparable.
    required: ['scenarioId', 'zone', 'network', 'demandProfile', 'interventions'],
    properties: {
        scenarioId: { type: 'string', description: 'Nombre corto, ej. "cierre-providencia"' },
        zone: { type: ['string', 'null'], description: 'Zona; null = la zona de la pregunta' },
        network: { type: 'string' },
        demandProfile: { type: 'string' },
        interventions: {
            type: 'array',
            items: {
                type: 'object',
                additionalProperties: false,
                required: ['type', 'edgeId', 'laneId', 'speedKmh', 'tlsId'],
                properties: {
                    type: { type: 'string', enum: INTERVENTION_TYPES },
                    edgeId: nullable('string'),
                    laneId: nullable('string'),
                    speedKmh: nullable('number'),
                    tlsId: nullable('string'),
                },
            },
        },
    },
};

export const AGENT_TOOLS = [
    fn('get_catalog', 'Redes, perfiles de demanda y tipos de intervención válidos.', { type: 'object', properties: {}, required: [] }),
    fn(
        'find_street',
        'Busca tramos de una calle por nombre (de OpenStreetMap) en la zona de la pregunta. Cada tramo trae edgeId, laneIds, pistas y las calles transversales de sus extremos: fromStreets (donde empieza) y toStreets (donde termina), en el sentido del tránsito. Usa crossStreet para ubicar "X entre A y B" o "X con A".',
        {
            type: 'object',
            required: ['name', 'crossStreet', 'network'],
            properties: {
                name: { type: 'string' },
                crossStreet: { type: ['string', 'null'], description: 'Calle transversal para filtrar tramos; null = todos' },
                network: { type: ['string', 'null'], description: 'null = red base' },
            },
        }
    ),
    fn('run_simulation', 'Simula un escenario. Devuelve un runRef, las métricas y las calles más congestionadas.', {
        type: 'object',
        required: ['scenario'],
        properties: { scenario: scenarioSchema },
    }),
    fn('compare', 'Compara dos corridas (por runRef): diferencias totales y calles más afectadas.', {
        type: 'object',
        required: ['baseRunRef', 'proposedRunRef'],
        properties: { baseRunRef: { type: 'string' }, proposedRunRef: { type: 'string' } },
    }),
    fn('final_answer', 'Respuesta final para el usuario.', {
        type: 'object',
        required: ['answer', 'recommendation', 'affectedEdges', 'assumptions'],
        properties: {
            answer: { type: 'string', description: 'Qué pasa, con números de las simulaciones y las calles afectadas por nombre.' },
            recommendation: {
                type: ['object', 'null'],
                additionalProperties: false,
                required: ['text', 'runRef'],
                properties: { text: { type: 'string' }, runRef: { type: 'string' } },
            },
            affectedEdges: { type: 'array', items: { type: 'string' }, description: 'edgeId de las calles más afectadas' },
            assumptions: { type: 'array', items: { type: 'string' } },
        },
    }),
];

// Quita los campos null que exige el esquema estricto.
export const cleanInterventions = (interventions = []) =>
    interventions.map((i) => Object.fromEntries(Object.entries(i).filter(([, v]) => v !== null && v !== undefined)));

// Resumen de un resultado para el modelo (todas las calles gastarían muchos tokens).
export const summarizeRun = (runRef, scenario, result) => ({
    runRef,
    scenario: {
        scenarioId: scenario.scenarioId,
        zone: scenario.zone,
        network: scenario.network,
        demandProfile: scenario.demandProfile,
        interventions: scenario.interventions,
    },
    metrics: result.metrics,
    mostCongested: [...result.edges]
        .filter((e) => e.level !== 'LOW')
        .sort((a, b) => (b.maxQueue ?? 0) - (a.maxQueue ?? 0))
        .slice(0, 8),
});
