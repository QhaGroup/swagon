import config from '../config/index.js';

// Cliente HTTP de simulation-api (FastAPI): la fuente de verdad de simulaciones, comparación e Impact Score.
// POST /ask usa solo esto: no simula con el SUMO local de este servicio.

export class SimulationApiError extends Error {
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

export default class SimulationApi {
    constructor({ baseUrl = config.simulationApi.url, fetchImpl = globalThis.fetch } = {}) {
        this.baseUrl = baseUrl.replace(/\/$/, '');
        this.fetch = fetchImpl;
    }

    #request = async (method, path, body) => {
        const res = await this.fetch(`${this.baseUrl}${path}`, {
            method,
            headers: body ? { 'Content-Type': 'application/json' } : undefined,
            body: body ? JSON.stringify(body) : undefined,
            signal: AbortSignal.timeout(15_000),
        });
        const data = await res.json().catch(() => null);
        if (!res.ok) {
            const err = data?.error || {};
            throw new SimulationApiError(res.status, err.code || 'SIMULATION_API_ERROR', err.message || `HTTP ${res.status} en ${path}`);
        }
        return data;
    };

    getComparison = (scenarioId) => this.#request('GET', `/scenarios/${encodeURIComponent(scenarioId)}/comparison`);
    getMap = (zoneId) => this.#request('GET', `/zones/${encodeURIComponent(zoneId)}/map`);
    listScenarios = (zoneId) => this.#request('GET', `/scenarios?zone_id=${encodeURIComponent(zoneId)}`);
    createScenario = (body) => this.#request('POST', '/scenarios', body);
    startRun = (scenarioId) => this.#request('POST', `/scenarios/${encodeURIComponent(scenarioId)}/runs`, {});
    getZone = (zoneId) => this.#request('GET', `/zones/${encodeURIComponent(zoneId)}`);
    exploreZone = ({ center, side_m: sideM, name }) => this.#request('POST', '/zones/explore', { center, ...(sideM ? { side_m: sideM } : {}), ...(name ? { name } : {}) });
    getCity = () => this.#request('GET', '/city');
    searchStreets = ({ q, comuna, near, limit = 10 }) => {
        const params = new URLSearchParams({ q, limit: String(limit) });
        if (comuna) params.set('comuna', comuna);
        if (near) params.set('near', Array.isArray(near) ? near.join(',') : near);
        return this.#request('GET', `/streets/search?${params}`);
    };
    getRun = (runId) => this.#request('GET', `/runs/${encodeURIComponent(runId)}`);

    // Espera a que el run termine (DONE) o falle. Un run SUMO (12 réplicas de 1 h simulada) tarda ~40-90 s.
    waitRun = async (runId, { timeoutMs = 180_000, everyMs = 2_000 } = {}) => {
        const until = Date.now() + timeoutMs;
        while (Date.now() < until) {
            const run = await this.getRun(runId);
            if (run.status === 'DONE') return run;
            if (run.status === 'FAILED') throw new SimulationApiError(502, 'RUN_FAILED', run.error?.message || 'La simulación falló');
            await sleep(everyMs);
        }
        throw new SimulationApiError(504, 'RUN_TIMEOUT', 'La simulación tardó demasiado');
    };
}
