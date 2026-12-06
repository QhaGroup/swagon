import express from 'express';
import HealthController from '../../controllers/health/health.controller.js';

const router = express.Router();
const healthController = new HealthController();

router.get('/', healthController.getStatus);

export default router;
