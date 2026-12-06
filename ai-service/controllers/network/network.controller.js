import { networkService } from '../../services/index.js';
import { send, sendUnexpected } from '../../utils/response.js';

export default class NetworkController {
    // GET /network?zone=providencia&network=base
    getNetwork = async (req, res) => {
        try {
            const response = networkService.getGeoJSON(req.query);
            return send(res, response);
        } catch (error) {
            return sendUnexpected(res, 'network', error);
        }
    };

    // GET /network/streets?q=leones&zone=providencia&network=base&limit=15
    findStreets = async (req, res) => {
        try {
            const response = networkService.findStreets(req.query);
            return send(res, response);
        } catch (error) {
            return sendUnexpected(res, 'network/streets', error);
        }
    };
}
