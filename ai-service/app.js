import express from 'express';
import cors from 'cors';

import config from './config/index.js';
import routes from './routes/index.js';
import requestLogger from './middlewares/requestLogger.js';
import notFound from './middlewares/notFound.js';
import errorHandler from './middlewares/errorHandler.js';

// Arma la app de Express sin levantar el servidor (así los tests pueden usarla directo).
const createApp = () => {
    const app = express();

    app.disable('x-powered-by');

    app.use(cors({
        origin: (origin, callback) => {
            // Sin origin = llamada servidor a servidor (el backend). Es el caso normal.
            if (!origin) return callback(null, true);
            if (config.allowedOrigins.length === 0 || config.allowedOrigins.includes(origin)) return callback(null, true);
            return callback(new Error('CORS bloqueado'), false);
        },
        credentials: true,
    }));

    app.use(express.json({ limit: '10mb' })); // /agent y /compare reciben resultados completos
    app.use(requestLogger);

    // Rutas del contrato: /health, /catalog, /network, /simulate, /compare, /agent
    app.use('/', routes);

    app.use(notFound);
    app.use(errorHandler);

    return app;
};

export default createApp;
