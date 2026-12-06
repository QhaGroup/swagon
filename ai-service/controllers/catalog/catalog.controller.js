import { catalogService } from '../../services/index.js';
import { send, sendUnexpected } from '../../utils/response.js';

export default class CatalogController {
    // GET /catalog
    getCatalog = async (req, res) => {
        try {
            const response = catalogService.getCatalog();
            return send(res, response);
        } catch (error) {
            return sendUnexpected(res, 'catalog', error);
        }
    };
}
