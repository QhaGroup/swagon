#!/usr/bin/env python3
"""
Calibra el VOLUMEN de la demanda de una zona con tiempos de viaje reales de Google Routes.

Idea: la red es real (OSM) pero la cantidad de autos no. Para cada horario:
  1. Se arman "tramos de medición" automáticamente: recorridos continuos de las avenidas
     principales de la zona, en cada sentido (Providencia, Andrés Bello, ...).
  2. Google dice cuánto se tarda cada tramo ese día y a esa hora (con tráfico).
  3. Se compara CONGESTIÓN, no tiempos absolutos: Google da tiempo con tráfico y sin tráfico
     (duration / staticDuration); SUMO, tiempo con la demanda y con la red casi vacía.
     (Los tiempos absolutos no sirven: incluso sin tráfico, en la calle real se anda más lento que
     en SUMO por peatones, buses, estacionamientos y semáforos con otros tiempos.)
  4. Se barre el factor de volumen y se elige el que mejor reproduce la congestión de Google.
  5. Validación: la mitad de los tramos se usa para ajustar y la otra mitad solo para comprobar.

Resultado: escribe el factor de cada perfil en zone.json (demandProfiles[].scale) y un resumen en
zone.json → calibration, con todos los tramos, los tiempos de Google y los de SUMO.

Se corre DENTRO del contenedor de herramientas (lee GOOGLE_MAPS_API_KEY del .env):
    docker compose run --rm tools scripts/calibrate.py providencia --date 2026-12-08
"""
import argparse
import datetime as dt
import gzip
import json
import math
import os
import statistics
import subprocess
import sys
import tempfile
import urllib.error
import urllib.request
import xml.etree.ElementTree as ET

sys.path.append(os.path.join(os.environ["SUMO_HOME"], "tools"))
import sumolib  # noqa: E402

# Hora local de cada perfil (Chile en diciembre: UTC-3)
PROFILE_TIMES = {"punta_manana": "08:00", "valle": "11:30", "punta_tarde": "18:30"}
WARMUP_SEC = 900
MEASURE_SEC = 3600
MIN_PROBE_M = 300
FREE_SCALE = 0.05                       # "red casi vacía" para medir el tiempo sin tráfico en SUMO
SCALES = [round(0.4 + 0.1 * i, 1) for i in range(15)]   # 0.4 … 1.8
ROUTES_URL = "https://routes.googleapis.com/directions/v2:computeRoutes"


def log(*a):
    print(*a, flush=True)


# ---------------------------------------------------------------------------
# 1) Tramos de medición
# ---------------------------------------------------------------------------
def build_probes(net, corridors):
    """Recorridos continuos de una misma avenida (siguiendo el sentido del tránsito)."""
    probes = []
    for name in corridors:
        edges = [e for e in net.getEdges() if e.getName() == name and e.allows("passenger")]
        # el sentido contrario de una calle doble vía no cuenta como "tramo anterior"
        def reverse(a, b):
            return a.getFromNode() == b.getToNode() and a.getToNode() == b.getFromNode()
        starts = [e for e in edges if not any(p.getName() == name and not reverse(p, e) for p in e.getIncoming())]
        for start in starts:
            chain, cur, seen = [start], start, {start.getID()}
            while True:
                nxt = [o for o in cur.getOutgoing() if o.getName() == name and o.getID() not in seen and o.allows("passenger") and not reverse(o, cur)]
                if not nxt:
                    break
                cur = max(nxt, key=lambda o: o.getLaneNumber())
                chain.append(cur)
                seen.add(cur.getID())
            length = sum(e.getLength() for e in chain)
            if length < MIN_PROBE_M:
                continue
            probes.append({"name": name, "edges": [e.getID() for e in chain], "lengthM": round(length)})
    # nombre legible con transversales de los extremos
    for p in probes:
        first, last = net.getEdge(p["edges"][0]), net.getEdge(p["edges"][-1])
        def cross(node):
            return sorted({e.getName() for e in node.getIncoming() + node.getOutgoing() if e.getName() and e.getName() != p["name"]})
        p["from"] = ", ".join(cross(first.getFromNode())[:2]) or "borde"
        p["to"] = ", ".join(cross(last.getToNode())[:2]) or "borde"
    return probes


def lonlat(net, xy):
    lon, lat = net.convertXY2LonLat(*xy)
    return {"latitude": round(lat, 6), "longitude": round(lon, 6)}


# ---------------------------------------------------------------------------
# 2) Google Routes
# ---------------------------------------------------------------------------
def google_duration(net, probe, departure, key):
    first, last = net.getEdge(probe["edges"][0]), net.getEdge(probe["edges"][-1])
    # puntos un poco hacia adentro de los extremos, para no caer en el cruce
    o = first.getShape()[0] if len(first.getShape()) < 2 else _along(first.getShape(), 5)
    d = last.getShape()[-1] if len(last.getShape()) < 2 else _along(last.getShape()[::-1], 5)
    mid = net.getEdge(probe["edges"][len(probe["edges"]) // 2])
    m = _along(mid.getShape(), mid.getLength() / 2)
    body = {
        "origin": {"location": {"latLng": lonlat(net, o)}},
        "destination": {"location": {"latLng": lonlat(net, d)}},
        "intermediates": [{"via": True, "location": {"latLng": lonlat(net, m)}}],
        "travelMode": "DRIVE",
        "routingPreference": "TRAFFIC_AWARE_OPTIMAL",
        "departureTime": departure,
    }
    req = urllib.request.Request(
        ROUTES_URL,
        data=json.dumps(body).encode(),
        headers={
            "Content-Type": "application/json",
            "X-Goog-Api-Key": key,
            "X-Goog-FieldMask": "routes.duration,routes.staticDuration,routes.distanceMeters",
        },
    )
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            route = (json.load(r).get("routes") or [{}])[0]
    except urllib.error.HTTPError as e:
        log(f"   ⚠️  Google respondió {e.code}: {e.read().decode()[:200]}")
        return None
    if not route:
        return None
    return {
        "sec": float(route["duration"].rstrip("s")),
        "staticSec": float(route.get("staticDuration", "0s").rstrip("s")),
        "distanceM": route.get("distanceMeters", 0),
    }


def _along(shape, dist):
    """Punto a 'dist' metros desde el inicio de una polilínea."""
    acc = 0.0
    for (x1, y1), (x2, y2) in zip(shape, shape[1:]):
        seg = math.hypot(x2 - x1, y2 - y1)
        if acc + seg >= dist and seg > 0:
            t = (dist - acc) / seg
            return (x1 + t * (x2 - x1), y1 + t * (y2 - y1))
        acc += seg
    return shape[-1]


# ---------------------------------------------------------------------------
# 3) SUMO
# ---------------------------------------------------------------------------
def simulate(net_file, demand_file, scale, seed=42):
    """Corre SUMO y devuelve {edgeId: tiempo medio de recorrido (s)} medido después del calentamiento."""
    with tempfile.TemporaryDirectory() as tmp:
        add = os.path.join(tmp, "add.xml")
        out = os.path.join(tmp, "edges.xml")
        with open(add, "w") as f:
            f.write(f'<additional><edgeData id="m" file="{out}" begin="{WARMUP_SEC}" end="{WARMUP_SEC + MEASURE_SEC}" excludeEmpty="true"/></additional>')
        subprocess.run(
            ["sumo", "-n", net_file, "-r", demand_file, "-a", add, "--end", str(WARMUP_SEC + MEASURE_SEC),
             "--scale", str(scale), "--seed", str(seed), "--device.rerouting.probability", "1",
             "--device.rerouting.period", "60", "--time-to-teleport", "300", "--no-step-log", "--no-warnings"],
            check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL,
        )
        times = {}
        for e in ET.parse(out).getroot().iter("edge"):
            if e.get("traveltime") and float(e.get("sampledSeconds", 0)) >= 30:
                times[e.get("id")] = float(e.get("traveltime"))
        return times


def probe_time(probe, times, net):
    """Tiempo simulado del tramo. Si un tramo no tuvo autos, se usa el tiempo a velocidad libre."""
    total = 0.0
    for eid in probe["edges"]:
        e = net.getEdge(eid)
        total += times.get(eid, e.getLength() / e.getSpeed())
    return total


def congestion(p, times, free_times, net):
    """Congestión simulada del tramo: tiempo con la demanda / tiempo con la red casi vacía."""
    return probe_time(p, times, net) / probe_time(p, free_times, net)


def target(p):
    """Congestión real según Google: tiempo con tráfico / tiempo sin tráfico (staticDuration)."""
    return p["google"]["sec"] / p["google"]["staticSec"]


def log_errors(probes, times, free_times, net):
    return [abs(math.log(congestion(p, times, free_times, net) / target(p))) for p in probes]


# ---------------------------------------------------------------------------
def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("zone")
    ap.add_argument("--date", required=True, help="Día típico a calibrar (YYYY-MM-DD), ej. un martes futuro")
    ap.add_argument("--corridors", default=None, help="Avenidas separadas por coma (por defecto, las principales de la zona)")
    ap.add_argument("--profiles", default=",".join(PROFILE_TIMES))
    args = ap.parse_args()

    key = os.environ.get("GOOGLE_MAPS_API_KEY")
    if not key:
        sys.exit("Falta GOOGLE_MAPS_API_KEY")

    zdir = os.path.join("sumo", "zones", args.zone)
    zone_path = os.path.join(zdir, "zone.json")
    zone = json.load(open(zone_path))
    net_file = os.path.join(zdir, "networks", "base.net.xml.gz")
    net = sumolib.net.readNet(net_file)

    # Avenidas principales: las de más largo total en la red
    if args.corridors:
        corridors = [c.strip() for c in args.corridors.split(",")]
    else:
        lengths = {}
        for e in net.getEdges():
            if e.getName() and e.getLaneNumber() >= 2:
                lengths[e.getName()] = lengths.get(e.getName(), 0) + e.getLength()
        corridors = [n for n, _ in sorted(lengths.items(), key=lambda kv: -kv[1])[:8]]
    log("Avenidas:", ", ".join(corridors))

    base_probes = build_probes(net, corridors)
    log(f"Tramos de medición: {len(base_probes)}")

    results = {}
    for profile_id in args.profiles.split(","):
        profile = next((p for p in zone["demandProfiles"] if p["id"] == profile_id), None)
        if not profile:
            log(f"⚠️  perfil {profile_id} no existe en zone.json"); continue
        departure = f"{args.date}T{PROFILE_TIMES[profile_id]}:00-03:00"
        log(f"\n=== {profile_id}  ({departure})")

        probes = []
        for p in base_probes:
            g = google_duration(net, p, departure, key)
            if not g:
                continue
            # Si Google tomó otro camino (distancia muy distinta), el tramo no sirve para comparar
            if abs(g["distanceM"] - p["lengthM"]) > 0.25 * p["lengthM"] or not g["staticSec"]:
                log(f"   descartado (Google usó otro camino: {g['distanceM']} m vs {p['lengthM']} m): {p['name']} {p['from']} → {p['to']}")
                continue
            probes.append({**p, "google": g})
        if len(probes) < 4:
            log("⚠️  muy pocos tramos válidos, se omite el perfil"); continue

        fit = probes[0::2]       # para ajustar
        check = probes[1::2]     # para validar
        demand_file = os.path.join(zdir, "demand", profile["file"])

        # Base "sin tráfico" de SUMO: la misma red casi vacía (5 % de la demanda).
        free_times = simulate(net_file, demand_file, FREE_SCALE)

        # Barrido del factor de volumen: se elige el que mejor reproduce la congestión de Google
        # en los tramos de ajuste (error = |log(congestión SUMO / congestión Google)|, promedio).
        best = None
        for scale in SCALES:
            times = simulate(net_file, demand_file, scale)
            e = statistics.mean(log_errors(fit, times, free_times, net))
            log(f"   factor {scale:<5} → error medio {100 * (math.exp(e) - 1):5.1f} %")
            if best is None or e < best[1]:
                best = (scale, e, times)
            elif e > best[1] * 1.5:
                break   # pasado el mínimo la red colapsa: no vale la pena seguir

        scale, _, times = best
        def err(ps):
            return round(100 * (math.exp(statistics.mean(log_errors(ps, times, free_times, net))) - 1), 1)
        result = {
            "departure": departure,
            "scale": scale,
            "fitErrorPct": err(fit),
            "validationErrorPct": err(check),
            "probes": [
                {"name": p["name"], "from": p["from"], "to": p["to"], "lengthM": p["lengthM"],
                 "googleSec": p["google"]["sec"], "googleStaticSec": p["google"]["staticSec"],
                 "googleCongestion": round(target(p), 2),
                 "sumoSec": round(probe_time(p, times, net), 1), "sumoFreeSec": round(probe_time(p, free_times, net), 1),
                 "sumoCongestion": round(congestion(p, times, free_times, net), 2),
                 "use": "fit" if p in fit else "validation"}
                for p in probes
            ],
        }
        results[profile_id] = result
        profile["scale"] = scale
        log(f"   ✅ factor {scale}  | error ajuste {result['fitErrorPct']} %  | error validación {result['validationErrorPct']} %")

    if not results:
        sys.exit("No se calibró ningún perfil")

    zone["calibration"] = {
        "method": "Google Routes API (tiempos de viaje con tráfico para un día típico) + ajuste del volumen en SUMO",
        "date": args.date,
        "calibratedAt": dt.datetime.now(dt.timezone.utc).isoformat(timespec="seconds"),
        "corridors": corridors,
        "profiles": results,
        "note": "Se calibra la CANTIDAD de autos; la distribución origen-destino sigue siendo sintética (desde el borde).",
    }
    zone["calibrated"] = True
    with open(zone_path, "w") as f:
        json.dump(zone, f, ensure_ascii=False, indent=2)
        f.write("\n")
    log(f"\n✅ Calibración guardada en {zone_path}")


if __name__ == "__main__":
    main()
