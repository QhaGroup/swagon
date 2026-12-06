import express from 'express';

import HealthRoutes from './health/healthRoutes.js';
import CatalogRoutes from './catalog/catalogRoutes.js';
import NetworkRoutes from './network/networkRoutes.js';
import SimulationRoutes from './simulation/simulationRoutes.js';
import CompareRoutes from './compare/compareRoutes.js';
import AgentRoutes from './agent/agentRoutes.js';
import AskRoutes from './ask/askRoutes.js';

// Todas las rutas del servicio. Para agregar un dominio: crear su carpeta en routes/,
// controllers/ y services/, y montarlo aquí.
const router = express.Router();

router.use('/health', HealthRoutes);
router.use('/catalog', CatalogRoutes);
router.use('/network', NetworkRoutes);
router.use('/simulate', SimulationRoutes);
router.use('/compare', CompareRoutes);
router.use('/agent', AgentRoutes);
router.use('/ask', AskRoutes); // asistente sobre simulation-api

export default router;
