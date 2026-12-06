// Último middleware: cualquier error que llegue aquí responde con el formato del contrato.
// eslint-disable-next-line no-unused-vars
const errorHandler = (err, req, res, next) => {
    if (err.type === 'entity.parse.failed') {
        return res.status(400).json({ error: 'INVALID_JSON', message: 'El cuerpo no es JSON válido' });
    }
    if (err.type === 'entity.too.large') {
        return res.status(413).json({ error: 'PAYLOAD_TOO_LARGE', message: 'El cuerpo es demasiado grande' });
    }
    if (err.message === 'CORS bloqueado') {
        return res.status(403).json({ error: 'CORS_BLOCKED', message: 'Origen no permitido' });
    }
    console.error('❌ Error no controlado:', err);
    return res.status(500).json({ error: 'INTERNAL_ERROR', message: 'Error inesperado' });
};

export default errorHandler;
