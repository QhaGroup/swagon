const notFound = (req, res) => res.status(404).json({ error: 'NOT_FOUND', message: `No existe ${req.method} ${req.path}` });

export default notFound;
