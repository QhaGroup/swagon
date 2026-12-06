import OpenAI from 'openai';

import config from '../config/index.js';

// Cliente de OpenAI compartido. null si no hay OPENAI_API_KEY (el agente responde 503).
const openai = config.openai.apiKey ? new OpenAI({ apiKey: config.openai.apiKey, timeout: 60_000 }) : null;

export default openai;
