import { simulationService } from '../../services/index.js';
import { send, sendUnexpected } from '../../utils/response.js';

export default class SimulationController {
    // POST /simulate
    simulate = async (req, res) => {
        try {
            const response = await simulationService.simulate(req.body);
            return send(res, response);
        } catch (error) {
            return sendUnexpected(res, 'simulate', error);
        }
    };
}
