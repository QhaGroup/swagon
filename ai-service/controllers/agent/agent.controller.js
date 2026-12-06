import { agentService } from '../../services/index.js';
import { send, sendUnexpected } from '../../utils/response.js';

export default class AgentController {
    // POST /agent
    ask = async (req, res) => {
        try {
            const response = await agentService.ask(req.body);
            return send(res, response);
        } catch (error) {
            return sendUnexpected(res, 'agent', error);
        }
    };
}
