import { askService } from '../../services/index.js';
import { validateAskRequest } from '../../validators/ask.validator.js';
import { send, sendUnexpected } from '../../utils/response.js';

export default class AskController {
    // POST /ask: lo llama simulation-api (POST /api/v1/assistant/ask)
    ask = async (req, res) => {
        try {
            const valid = validateAskRequest(req.body);
            if (!valid.success) return send(res, valid);
            return send(res, await askService.ask(valid.data));
        } catch (error) {
            return sendUnexpected(res, 'ask', error);
        }
    };
}
