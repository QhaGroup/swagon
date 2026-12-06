import { healthService } from '../../services/index.js';
import { send, sendUnexpected } from '../../utils/response.js';

export default class HealthController {
    // GET /health
    getStatus = async (req, res) => {
        try {
            const response = healthService.getStatus();
            return send(res, response);
        } catch (error) {
            return sendUnexpected(res, 'health', error);
        }
    };
}
