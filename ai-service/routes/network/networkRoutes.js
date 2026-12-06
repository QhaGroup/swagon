import express from 'express';
import NetworkController from '../../controllers/network/network.controller.js';

const router = express.Router();
const networkController = new NetworkController();

router.get('/', networkController.getNetwork);
router.get('/streets', networkController.findStreets);

export default router;
