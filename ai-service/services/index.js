// Crea cada service una sola vez y conecta sus dependencias.
// Así todos comparten el mismo caché de simulaciones y la misma red en memoria.
// Para agregar un dominio nuevo: crear su service aquí y exportarlo.

import networkService from './network/network.service.js';
import CatalogService from './catalog/catalog.service.js';
import SimulationService from './simulation/simulation.service.js';
import CompareService from './compare/compare.service.js';
import AgentService from './agent/agent.service.js';
import ExplainService from './explain/explain.service.js';
import HealthService from './health/health.service.js';
import AskService from './ask/ask.service.js';

const catalogService = new CatalogService();
const simulationService = new SimulationService();
const compareService = new CompareService();
const agentService = new AgentService({ simulationService, compareService, catalogService });
const explainService = new ExplainService({ simulationService, compareService });
simulationService.explainer = explainService; // POST /simulate devuelve también la explicación en palabras
const healthService = new HealthService({ simulationService });
const askService = new AskService();

export { networkService, catalogService, simulationService, compareService, agentService, explainService, healthService, askService };
