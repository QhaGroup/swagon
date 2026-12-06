import dotenv from 'dotenv';
import path from 'path';

dotenv.config();

const root = process.cwd();
// Carpeta con zones/<zona>/. Se puede cambiar para probar con otras redes sin tocar sumo/.
const sumoDir = process.env.SUMO_DIR ? path.resolve(process.env.SUMO_DIR) : path.join(root, 'sumo');

const config = {
    port: Number(process.env.PORT) || 5002,
    allowedOrigins: (process.env.ALLOWED_ORIGINS || '').split(',').map((o) => o.trim()).filter(Boolean),
    mock: process.env.MOCK === '1',
    // Zona que se usa cuando el escenario no indica "zone"
    defaultZone: process.env.DEFAULT_ZONE || 'providencia',

    sumo: {
        bin: process.env.SUMO_BIN || 'sumo',
        timeoutSec: Number(process.env.SUMO_TIMEOUT_SEC) || 120,
        seed: Number(process.env.SUMO_SEED) || 42,
        warmupSec: Number(process.env.WARMUP_SEC ?? 900),
        teleportSec: 300,
        queuePeriodSec: 10,
    },

    openai: {
        apiKey: process.env.OPENAI_API_KEY,
        model: process.env.OPENAI_MODEL || 'gpt-4.1',
        maxSimulations: Number(process.env.AGENT_MAX_SIMULATIONS) || 4,
    },

    // simulation-api (FastAPI): fuente de verdad para POST /ask. En Docker Compose: http://simulation-api:8000/api/v1
    simulationApi: {
        url: process.env.SIMULATION_API_URL || 'http://localhost:8000/api/v1',
    },

    paths: {
        root,
        sumo: sumoDir,
        zones: path.join(sumoDir, 'zones'),
        runs: path.join(root, 'runs'),
        mocks: path.join(root, 'mocks'),
    },
};

export default config;
