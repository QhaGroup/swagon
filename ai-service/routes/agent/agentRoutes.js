import express from 'express';
import AgentController from '../../controllers/agent/agent.controller.js';

const router = express.Router();
const agentController = new AgentController();

router.post('/', agentController.ask);

export default router;
