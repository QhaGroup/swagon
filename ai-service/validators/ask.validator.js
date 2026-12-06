import { ok, fail } from '../utils/response.js';

const MAX_QUESTION_LENGTH = 1000;
const optionalId = (v) => (typeof v === 'string' && v.trim() ? v.trim() : null);

// POST /ask  { question, zone_id, selected_edge_id?, scenario_id? }  (contrato con simulation-api)
export const validateAskRequest = (body) => {
    const question = typeof body?.question === 'string' ? body.question.trim() : '';
    if (!question) return fail(400, 'INVALID_QUESTION', 'Falta "question"');
    if (question.length > MAX_QUESTION_LENGTH) {
        return fail(400, 'INVALID_QUESTION', `"question" no puede superar ${MAX_QUESTION_LENGTH} caracteres`);
    }
    const zoneId = optionalId(body.zone_id);
    if (!zoneId) return fail(400, 'INVALID_QUESTION', 'Falta "zone_id"');
    return ok({ question, zone_id: zoneId, selected_edge_id: optionalId(body.selected_edge_id), scenario_id: optionalId(body.scenario_id) });
};
