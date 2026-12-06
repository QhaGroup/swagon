import express from 'express';
import AskController from '../../controllers/ask/ask.controller.js';

const router = express.Router();
const askController = new AskController();

router.post('/', askController.ask);

export default router;
