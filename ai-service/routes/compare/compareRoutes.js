import express from 'express';
import CompareController from '../../controllers/compare/compare.controller.js';

const router = express.Router();
const compareController = new CompareController();

router.post('/', compareController.compare);

export default router;
