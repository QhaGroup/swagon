// Normaliza texto para buscar calles: sin tildes, minúsculas, sin abreviaturas comunes.
export const normalizeText = (s = '') =>
    s
        .normalize('NFD')
        .replace(/[̀-ͯ]/g, '')
        .toLowerCase()
        .replace(/\b(avenida|av\.?|calle|pasaje|psje\.?)\s+/g, '')
        .replace(/[^a-z0-9 ]/g, ' ')
        .replace(/\s+/g, ' ')
        .trim();
