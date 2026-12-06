import express from 'express';
import SimulationController from '../../controllers/simulation/simulation.controller.js';

const router = express.Router();
const simulationController = new SimulationController();

router.post('/', simulationController.simulate);

export default router;
