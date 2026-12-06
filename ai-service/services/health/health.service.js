import config from '../../config/index.js';
import networkService from '../network/network.service.js';
import { ok } from '../../utils/response.js';

const startedAt = new Date();

// Estado del servicio: si está arriba, en qué modo y qué redes cargó.
export default class HealthService {
    constructor({ simulationService }) {
        this.simulationService = simulationService;
    }

    // GET /health
    getStatus = () =>
        ok({
            status: 'ok',
            mock: config.mock,
            uptimeSec: Math.round((Date.now() - startedAt.getTime()) / 1000),
            defaultZone: networkService.defaultZoneId,
            networks: networkService.loadedNetworks(),
            agent: { configured: !!config.openai.apiKey, model: config.openai.model },
            cache: { results: this.simulationService.cacheSize() },
        });
}
