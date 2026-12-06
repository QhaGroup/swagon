// Formato interno de los services y cómo se traduce al contrato HTTP.
//
// Los services devuelven:
//   ok(data)                          → { success: true, data }
//   fail(status, error, message)      → { success: false, status, error, message }
//
// Los controllers responden según el contrato (PROYECTO.md, sección 6):
//   éxito → el dato directo, con 200
//   error → { error: "CODIGO", message }, con su código HTTP

export const ok = (data) => ({ success: true, data });

export const fail = (status, error, message) => ({ success: false, status, error, message });

export const send = (res, response) => {
    if (response.success) return res.status(200).json(response.data);
    return res.status(response.status || 400).json({ error: response.error, message: response.message });
};

export const sendUnexpected = (res, where, error) => {
    console.error(`❌ Controller - Error en ${where}:`, error);
    return res.status(500).json({ error: 'INTERNAL_ERROR', message: `Error inesperado en ${where}` });
};
