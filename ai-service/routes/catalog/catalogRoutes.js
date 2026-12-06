import express from 'express';
import CatalogController from '../../controllers/catalog/catalog.controller.js';

const router = express.Router();
const catalogController = new CatalogController();

router.get('/', catalogController.getCatalog);

export default router;
