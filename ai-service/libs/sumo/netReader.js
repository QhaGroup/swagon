import fs from 'fs';
import zlib from 'zlib';
import { XMLParser } from 'fast-xml-parser';

// Lee una red de SUMO (.net.xml o .net.xml.gz) y devuelve sus calles, pistas y semáforos.
// Se omiten las calles internas de los cruces (function="internal").

const parser = new XMLParser({
    ignoreAttributes: false,
    attributeNamePrefix: '',
    isArray: (name) => ['edge', 'lane', 'tlLogic'].includes(name),
});

const msToKmh = (ms) => Math.round(Number(ms) * 3.6 * 10) / 10;

export const readNet = (filePath) => {
    const raw = fs.readFileSync(filePath);
    const xml = filePath.endsWith('.gz') ? zlib.gunzipSync(raw).toString('utf8') : raw.toString('utf8');
    const net = parser.parse(xml).net;

    const edges = [];
    for (const e of net.edge || []) {
        if (e.function === 'internal') continue;
        const lanes = (e.lane || []).map((l) => ({
            laneId: l.id,
            index: Number(l.index),
            speedKmh: msToKmh(l.speed),
            length: Number(l.length),
        }));
        edges.push({
            edgeId: e.id,
            name: e.name || '',
            from: e.from,
            to: e.to,
            lanes,
            speedKmh: Math.max(...lanes.map((l) => l.speedKmh)),
            length: lanes[0]?.length || 0,
        });
    }

    return { edges, tlsIds: (net.tlLogic || []).map((t) => t.id) };
};
