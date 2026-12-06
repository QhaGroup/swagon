import networkService from '../network/network.service.js';
import { INTERVENTION_TYPES } from '../../config/catalog.js';
import { ok } from '../../utils/response.js';

// Lo que se publica de cada zona (sin rutas de archivos internas).
const publicZone = (z) => ({
    id: z.id,
    label: z.label,
    center: z.center,
    bbox: z.bbox,
    viewBbox: z.viewBbox,
    calibrated: !!z.calibrated,
    networks: z.networkMeta.filter((n) => z.networks.has(n.id)).map(({ id, label }) => ({ id, label })),
    demandProfiles: (z.demandProfiles || []).map(({ id, label }) => ({ id, label })),
    trafficLights: z.trafficLights || [],
});

// Opciones válidas para armar escenarios, por zona. Vienen de sumo/zones/<zona>/zone.json.
export default class CatalogService {
    // GET /catalog
    getCatalog = () => {
        const zones = networkService.listZones().map(publicZone);
        const def = zones.find((z) => z.id === networkService.defaultZoneId);
        return ok({
            defaultZone: networkService.defaultZoneId,
            zones,
            // Compatibilidad: redes y perfiles de la zona por defecto, como en el contrato original
            networks: def?.networks || [],
            demandProfiles: def?.demandProfiles || [],
            interventionTypes: INTERVENTION_TYPES,
        });
    };
}
