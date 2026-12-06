import { compareService } from '../../services/index.js';
import { send, sendUnexpected } from '../../utils/response.js';

export default class CompareController {
    // POST /compare
    compare = async (req, res) => {
        try {
            const response = compareService.compareRequest(req.body);
            return send(res, response);
        } catch (error) {
            return sendUnexpected(res, 'compare', error);
        }
    };
}
