import fs from 'fs';
import path from 'path';

import config from '../../config/index.js';
import networkService from '../network/network.service.js';
import { validateScenario } from '../../validators/scenario.validator.js';
import { buildAdditional, effectiveSpeedLimits, closedEdges } from '../../libs/sumo/scenarioBuilder.js';
import { runSumo } from '../../libs/sumo/sumoRunner.js';
import { parseResults } from '../../libs/sumo/resultParser.js';
import { scenarioHash } from '../../utils/hash.js';
import { ok, fail } from '../../utils/response.js';

const CACHE_SIZE = 100;
const readMock = (file) => JSON.parse(fs.readFileSync(path.join(config.paths.mocks, file), 'utf8'));

// Orquesta una simulación: validar → armar .add.xml → correr SUMO → leer resultados → responder.
// No guarda nada de forma permanente: el backend persiste. Solo mantiene un caché en memoria
// (con semilla fija, el mismo escenario da el mismo resultado), para que el agente no repita corridas.
export default class SimulationService {
    constructor() {
        this.cache = new Map(); // hash → resultado (sin scenarioId)
        this.inFlight = new Map(); // hash → promesa, si dos piden lo mismo a la vez
        this.explainer = null; // ExplainService (services/index.js): agrega "explanation" a POST /simulate
    }

    // POST /simulate  → resultado + "explanation" (el resultado en palabras, escrito por la IA).
    // Con "explain": false en el body no se pide la explicación (responde más rápido).
    simulate = async (body) => {
        const validation = validateScenario(body);
        if (!validation.success) return validation;
        const scenario = validation.data;
        const response = await this.simulateValid(scenario);
        if (!response.success) return response;
        const explanation = this.explainer && body.explain !== false ? await this.explainer.explain(scenario, response.data) : null;
        return ok({ ...response.data, explanation });
    };

    // Para un escenario ya validado (lo usa también el agente).
    simulateValid = async (scenario) => {
        if (config.mock) return ok(this.#mockResult(scenario));

        const hash = scenarioHash(scenario);
        const cached = this.cache.get(hash);
        if (cached) return ok({ ...cached, scenarioId: scenario.scenarioId, cached: true });

        if (!this.inFlight.has(hash)) {
            this.inFlight.set(hash, this.#run(scenario, hash).finally(() => this.inFlight.delete(hash)));
        }
        const response = await this.inFlight.get(hash);
        if (!response.success) return response;
        return ok({ ...response.data, scenarioId: scenario.scenarioId });
    };

    // Guarda en el caché un resultado que ya se conoce (ej. el escenario base que manda el backend al agente).
    remember = (scenario, result) => {
        if (!result?.metrics) return;
        const { scenarioId, cached, ...rest } = result;
        this.#store(scenarioHash(scenario), rest);
    };

    cacheSize = () => this.cache.size;

    #run = async (scenario, hash) => {
        const network = networkService.get(scenario.zone, scenario.network);
        if (!network.netFile) {
            return fail(503, 'NETWORK_NOT_READY', `La zona "${scenario.zone}" no tiene red de SUMO (solo mock). Usa MOCK=1 o genera la zona.`);
        }

        const profile = networkService.getDemandProfile(scenario.zone, scenario.demandProfile);
        const demandFile = networkService.demandFile(scenario.zone, profile);
        if (!fs.existsSync(demandFile)) {
            return fail(503, 'DEMAND_NOT_READY', `Falta el archivo de demanda sumo/zones/${scenario.zone}/demand/${profile.file}`);
        }

        const warmupSec = config.sumo.warmupSec;
        const endSec = warmupSec + scenario.durationSec;
        const runDir = path.join(config.paths.runs, `${new Date().toISOString().replace(/[:.]/g, '-')}_${scenario.zone}_${hash}`);
        fs.mkdirSync(runDir, { recursive: true });
        fs.writeFileSync(path.join(runDir, 'scenario.json'), JSON.stringify(scenario, null, 2));

        try {
            const addFile = buildAdditional({ scenario, network, runDir, warmupSec, endSec });
            const { runtimeSec } = await runSumo({ netFile: network.netFile, demandFile, addFile, scale: profile.scale, runDir, endSec });
            const parsed = parseResults({
                runDir,
                network,
                durationSec: scenario.durationSec,
                warmupSec,
                speedLimits: effectiveSpeedLimits(scenario),
                closed: closedEdges(scenario),
            });

            // Si SUMO no cargó ningún auto, la demanda está vacía o es inválida: es un error, no "0 de demora".
            if (parsed.loadedVehicles === 0) {
                return fail(500, 'EMPTY_SIMULATION', `SUMO no cargó ningún vehículo. Revisa sumo/zones/${scenario.zone}/demand/${profile.file} (ver ${path.basename(runDir)}/sumo.log)`);
            }
            const { loadedVehicles, ...rest } = parsed;
            const result = { runtimeSec, ...rest };
            fs.writeFileSync(path.join(runDir, 'result.json'), JSON.stringify(result));
            this.#store(hash, result);
            console.log(`🚦 ${scenario.scenarioId} (${hash}) simulado en ${runtimeSec} s`);
            return ok(result);
        } catch (error) {
            console.error(`❌ Simulación ${scenario.scenarioId} falló:`, error.message);
            const status = error.code === 'SUMO_TIMEOUT' ? 504 : 500;
            return fail(status, error.code || 'SIMULATION_FAILED', error.message);
        }
    };

    #store = (hash, result) => {
        this.cache.delete(hash);
        this.cache.set(hash, result);
        if (this.cache.size > CACHE_SIZE) this.cache.delete(this.cache.keys().next().value);
    };

    // Modo mock: sin intervenciones → resultado base; con intervenciones → resultado "con cierre".
    #mockResult = (scenario) => {
        const mock = readMock(scenario.interventions.length ? 'simulate.proposed.json' : 'simulate.base.json');
        return { ...mock, scenarioId: scenario.scenarioId };
    };
}
