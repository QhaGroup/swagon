import config from './config/index.js';
import createApp from './app.js';
import { networkService } from './services/index.js';

// La red se carga a memoria una vez, antes de aceptar peticiones.
await networkService.load();

const app = createApp();

const server = app.listen(config.port, '0.0.0.0', () => {
    console.log(`✅ Simulation Service corriendo en http://0.0.0.0:${config.port}${config.mock ? ' (MOCK)' : ''}`);
});

// El agente puede tardar varios minutos (varias simulaciones + OpenAI).
server.requestTimeout = 5 * 60 * 1000;

const shutdown = (signal) => {
    console.log(`🛑 ${signal} recibido, cerrando...`);
    server.close(() => process.exit(0));
    setTimeout(() => process.exit(1), 10_000).unref();
};

process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
