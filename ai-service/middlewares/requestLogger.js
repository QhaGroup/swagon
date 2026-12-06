// Registra cada petición: método, ruta, código y duración. Ej: "POST /simulate 200 12.4 s"
const requestLogger = (req, res, next) => {
    if (req.path === '/health' || process.env.NODE_ENV === 'test') return next();
    const started = process.hrtime.bigint();
    res.on('finish', () => {
        const ms = Number(process.hrtime.bigint() - started) / 1e6;
        const time = ms >= 1000 ? `${(ms / 1000).toFixed(1)} s` : `${Math.round(ms)} ms`;
        const icon = res.statusCode >= 500 ? '❌' : res.statusCode >= 400 ? '⚠️ ' : '➡️ ';
        console.log(`${icon} ${req.method} ${req.originalUrl} ${res.statusCode} ${time}`);
    });
    next();
};

export default requestLogger;
