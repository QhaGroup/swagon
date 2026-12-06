import { ok, fail } from '../utils/response.js';

const isResult = (r) => r && typeof r === 'object' && r.metrics && typeof r.metrics === 'object' && Array.isArray(r.edges);

// POST /compare  { base: SimulationResult, proposed: SimulationResult, limit? }
export const validateCompare = (body) => {
    if (!isResult(body?.base) || !isResult(body?.proposed)) {
        return fail(400, 'INVALID_COMPARISON', 'Se esperan "base" y "proposed" con formato SimulationResult (metrics y edges)');
    }
    const limit = body.limit === undefined ? 20 : Number(body.limit);
    if (!Number.isInteger(limit) || limit < 0 || limit > 5000) {
        return fail(400, 'INVALID_COMPARISON', '"limit" debe ser un entero entre 0 y 5000 (0 = todas las calles)');
    }
    return ok({ base: body.base, proposed: body.proposed, limit });
};
