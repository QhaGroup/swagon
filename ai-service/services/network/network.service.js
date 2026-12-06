import fs from 'fs';
import path from 'path';

import config from '../../config/index.js';
import { readNet } from '../../libs/sumo/netReader.js';
import { normalizeText } from '../../utils/text.js';
import { ok, fail } from '../../utils/response.js';

// Mantiene en memoria cada ZONA con sus redes: calles, pistas, nombres, semáforos y el GeoJSON del mapa.
// Se carga una vez al arrancar (server.js) y la usan el validador, la simulación y el agente.
//
// Una zona es una carpeta en sumo/zones/<zona>/ (ver scripts/build-zone.sh):
//   zone.json                     ficha: nombre, centro, bbox, redes, perfiles de demanda, semáforos UOCT
//   networks/<red>.net.xml(.gz)   calles, pistas, velocidades y semáforos (lo que usa SUMO)
//   networks/<red>.geojson        geometría del mapa (net2geojson.py desde la MISMA red)
//   demand/*.rou.xml              viajes
//
// Con MOCK=1 (o si no hay zonas) se usa la zona de ejemplo de mocks/ (zone.json + network.geojson).

const findFile = (...candidates) => candidates.find((p) => fs.existsSync(p));
const readJson = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

class NetworkService {
    constructor() {
        this.zones = new Map(); // zoneId → { ...zone.json, dir, source, networks: Map(networkId → net) }
        this.defaultZoneId = null;
    }

    load = async () => {
        this.zones.clear();

        const zoneDirs = config.mock ? [] : this.#discoverZones();
        for (const dir of zoneDirs) this.#loadZone(dir, { mock: false });

        if (this.zones.size === 0) {
            if (!config.mock) console.warn(`⚠️  No hay zonas en ${config.paths.zones}: se usa la zona de ejemplo (mock)`);
            this.#loadZone(config.paths.mocks, { mock: true });
        }

        this.defaultZoneId = this.zones.has(config.defaultZone) ? config.defaultZone : [...this.zones.keys()][0];
        console.log(`📍 Zona por defecto: ${this.defaultZoneId}`);
    };

    #discoverZones = () => {
        if (!fs.existsSync(config.paths.zones)) return [];
        return fs
            .readdirSync(config.paths.zones, { withFileTypes: true })
            .filter((d) => d.isDirectory() && fs.existsSync(path.join(config.paths.zones, d.name, 'zone.json')))
            .map((d) => path.join(config.paths.zones, d.name))
            .sort();
    };

    #loadZone = (dir, { mock }) => {
        const meta = readJson(path.join(dir, 'zone.json'));
        const zone = { ...meta, networkMeta: meta.networks, dir, source: mock ? 'mock' : 'sumo', networks: new Map() };
        const mockGeo = mock ? readJson(path.join(dir, 'network.geojson')) : null;

        for (const { id } of meta.networks) {
            const net = { id, zoneId: meta.id, netFile: null, edges: new Map(), lanes: new Map(), tls: new Set() };

            if (mock) {
                this.#indexGeoJSON(net, mockGeo);
                net.geojson = this.#buildGeoJSON(net, mockGeo);
            } else {
                const netDir = path.join(dir, 'networks');
                net.netFile = findFile(path.join(netDir, `${id}.net.xml.gz`), path.join(netDir, `${id}.net.xml`));
                if (!net.netFile) {
                    console.warn(`⚠️  Zona "${meta.id}": falta networks/${id}.net.xml(.gz), se omite la red "${id}"`);
                    continue;
                }
                this.#indexNet(net, readNet(net.netFile));
                const geoFile = findFile(path.join(netDir, `${id}.geojson`));
                net.geojson = geoFile ? this.#buildGeoJSON(net, readJson(geoFile)) : { type: 'FeatureCollection', features: [] };
                if (!geoFile) console.warn(`⚠️  Zona "${meta.id}": falta networks/${id}.geojson (el mapa saldrá vacío)`);
            }

            this.#indexCrossStreets(net, meta.nodeAliases || {});
            zone.networks.set(id, net);
            console.log(`🗺️  ${meta.id}/${id}: ${net.edges.size} calles, ${net.tls.size} semáforos (${zone.source})`);
        }

        if (zone.networks.size) this.zones.set(meta.id, zone);
    };

    #addEdge = (net, edge) => {
        net.edges.set(edge.edgeId, edge);
        edge.laneIds.forEach((laneId, index) => net.lanes.set(laneId, { laneId, index, edgeId: edge.edgeId }));
    };

    #indexNet = (net, { edges, tlsIds }) => {
        for (const e of edges) {
            this.#addEdge(net, {
                edgeId: e.edgeId,
                name: e.name,
                from: e.from,
                to: e.to,
                lanes: e.lanes.length,
                laneIds: e.lanes.map((l) => l.laneId),
                speedKmh: e.speedKmh,
                length: e.length,
            });
        }
        tlsIds.forEach((t) => net.tls.add(t));
    };

    #indexGeoJSON = (net, geo) => {
        for (const { properties: p = {} } of geo.features || []) {
            if (p.tlsId) {
                net.tls.add(p.tlsId);
                continue;
            }
            const edgeId = p.edgeId ?? p.id;
            if (!edgeId) continue;
            const laneIds = p.laneIds || Array.from({ length: p.lanes || 1 }, (_, i) => `${edgeId}_${i}`);
            this.#addEdge(net, { edgeId, name: p.name || '', lanes: laneIds.length, laneIds, speedKmh: p.speedKmh || 50, length: p.length || 0 });
        }
    };

    // Para cada tramo, los nombres de las calles que se cruzan en sus extremos.
    // Así "Providencia entre Los Leones y Holanda" se puede ubicar: desde Los Leones, hasta Holanda.
    // nodeAliases (zone.json) agrega nombres a cruces que la red no nombra (ej. una calle que pasa en túnel).
    #indexCrossStreets = (net, nodeAliases) => {
        const byNode = new Map();
        for (const [node, names] of Object.entries(nodeAliases)) {
            if (Array.isArray(names)) byNode.set(node, new Set(names));
        }
        for (const e of net.edges.values()) {
            for (const node of [e.from, e.to]) {
                if (!node) continue;
                if (!byNode.has(node)) byNode.set(node, new Set());
                if (e.name) byNode.get(node).add(e.name);
            }
        }
        for (const e of net.edges.values()) {
            const others = (node) => [...(byNode.get(node) || [])].filter((n) => n !== e.name).sort();
            e.fromStreets = e.from ? others(e.from) : [];
            e.toStreets = e.to ? others(e.to) : [];
        }
    };

    // GeoJSON con las propiedades del contrato (edgeId, name, lanes, speedKmh, laneIds), tomadas de la red.
    // Se descartan geometrías de calles que la red no tiene, para que el mapa nunca muestre un ID inválido.
    #buildGeoJSON = (net, geo) => ({
        type: 'FeatureCollection',
        features: (geo.features || [])
            .map((f) => {
                const p = f.properties || {};
                if (p.tlsId) return net.tls.has(p.tlsId) ? { type: 'Feature', geometry: f.geometry, properties: { tlsId: p.tlsId } } : null;
                if (p.element && p.element !== 'edge') return null;
                const edge = net.edges.get(p.edgeId ?? p.id);
                if (!edge) return null;
                const { edgeId, name, lanes, speedKmh, laneIds } = edge;
                return { type: 'Feature', geometry: f.geometry, properties: { edgeId, name, lanes, speedKmh, laneIds } };
            })
            .filter(Boolean),
    });

    // --- Consultas internas (las usan otros services) ---

    resolveZoneId = (zoneId) => zoneId || this.defaultZoneId;

    getZone = (zoneId) => this.zones.get(this.resolveZoneId(zoneId));

    listZones = () => [...this.zones.values()];

    defaultNetworkId = (zoneId) => {
        const zone = this.getZone(zoneId);
        return zone?.networks.has('base') ? 'base' : zone?.networks.keys().next().value;
    };

    defaultDemandProfileId = (zoneId) => this.getZone(zoneId)?.demandProfiles?.[0]?.id;

    getDemandProfile = (zoneId, profileId) => this.getZone(zoneId)?.demandProfiles?.find((p) => p.id === profileId);

    demandFile = (zoneId, profile) => path.join(this.getZone(zoneId).dir, 'demand', profile.file);

    has = (zoneId, networkId) => !!this.getZone(zoneId)?.networks.has(networkId);

    get = (zoneId, networkId) => this.getZone(zoneId)?.networks.get(networkId);

    getEdge = (zoneId, networkId, edgeId) => this.get(zoneId, networkId)?.edges.get(edgeId);

    getLane = (zoneId, networkId, laneId) => this.get(zoneId, networkId)?.lanes.get(laneId);

    hasTls = (zoneId, networkId, tlsId) => !!this.get(zoneId, networkId)?.tls.has(tlsId);

    loadedNetworks = () =>
        this.listZones().flatMap((z) =>
            [...z.networks.values()].map((n) => ({ zone: z.id, id: n.id, source: z.source, edges: n.edges.size, tls: n.tls.size }))
        );

    // Busca tramos por nombre (de OSM): nombre exacto primero, luego los que lo contienen.
    // Cada tramo trae las calles transversales de sus extremos (fromStreets → toStreets, en el sentido del tránsito).
    // crossStreet (opcional) deja solo los tramos que tocan esa calle en algún extremo.
    searchStreets = (zoneId, networkId, query, limit = 15, crossStreet = null) => {
        const net = this.get(zoneId, networkId);
        const q = normalizeText(query);
        if (!net || !q) return [];
        const words = q.split(' ');
        const cross = crossStreet ? normalizeText(crossStreet) : null;
        const touches = (e) => [...e.fromStreets, ...e.toStreets].some((s) => normalizeText(s).includes(cross));

        return [...net.edges.values()]
            .map((edge) => {
                const n = normalizeText(edge.name);
                if (!n) return null;
                const score = n === q ? 3 : n.includes(q) ? 2 : words.every((w) => n.includes(w)) ? 1 : 0;
                if (!score || (cross && !touches(edge))) return null;
                return { score, edge };
            })
            .filter(Boolean)
            .sort((a, b) => b.score - a.score || b.edge.lanes - a.edge.lanes)
            .slice(0, limit)
            .map(({ edge: { edgeId, name, lanes, laneIds, speedKmh, fromStreets = [], toStreets = [] } }) => ({
                edgeId,
                name,
                lanes,
                laneIds,
                speedKmh,
                fromStreets,
                toStreets,
            }));
    };

    // Valida zona y red de una consulta; devuelve los IDs resueltos o un error.
    #resolve = ({ zone, network } = {}) => {
        const zoneId = this.resolveZoneId(zone);
        if (!this.zones.has(zoneId)) return fail(400, 'UNKNOWN_ID', `Zona desconocida: ${zone}`);
        const networkId = network || this.defaultNetworkId(zoneId);
        if (!this.has(zoneId, networkId)) return fail(400, 'UNKNOWN_ID', `Red desconocida en "${zoneId}": ${networkId}`);
        return ok({ zoneId, networkId });
    };

    // --- Casos de uso de los endpoints ---

    // GET /network?zone=providencia&network=base
    getGeoJSON = (query = {}) => {
        const r = this.#resolve(query);
        if (!r.success) return r;
        return ok(this.get(r.data.zoneId, r.data.networkId).geojson);
    };

    // GET /network/streets?q=providencia&cross=holanda&zone=providencia&network=base&limit=15
    findStreets = (query = {}) => {
        const r = this.#resolve(query);
        if (!r.success) return r;
        const { q, cross = null, limit = 15 } = query;
        if (!q || String(q).trim().length < 2) return fail(400, 'INVALID_QUERY', 'El parámetro "q" debe tener al menos 2 caracteres');
        const max = Math.min(Math.max(Number(limit) || 15, 1), 50);
        const { zoneId, networkId } = r.data;
        return ok({ zone: zoneId, network: networkId, query: q, cross, streets: this.searchStreets(zoneId, networkId, q, max, cross) });
    };
}

const networkService = new NetworkService();

export default networkService;
