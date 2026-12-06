import { ok, fail } from '../utils/response.js';

const MAX_QUESTION_LENGTH = 1000;

// POST /agent  { question, zone?, context?: { currentScenario, baseResult } }
export const validateAgentRequest = (body) => {
    const question = typeof body?.question === 'string' ? body.question.trim() : '';
    if (!question) return fail(400, 'INVALID_QUESTION', 'Falta "question"');
    if (question.length > MAX_QUESTION_LENGTH) {
        return fail(400, 'INVALID_QUESTION', `"question" no puede superar ${MAX_QUESTION_LENGTH} caracteres`);
    }
    const context = body.context && typeof body.context === 'object' ? body.context : {};
    const zone = typeof body.zone === 'string' && body.zone ? body.zone : context.currentScenario?.zone || null;
    return ok({ question, zone, context });
};
