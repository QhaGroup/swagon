"""Implementación de `build_zone`: recorta la red ciudad, calibra con SECTRA y exporta la zona (docs/santiago.md).

Pasos (progreso entre paréntesis):
  1. Recorte de la red ciudad al bbox con netconvert           (0.05-0.30)
  2. Demanda de autos: SECTRA dentro del bbox + routeSampler    (0.30-0.70)
  3. Buses (randomTrips) y osm.sumocfg                          (0.70-0.80)
  4. zone.json / map.json / traffic_lights.json                 (0.80-0.95)
  5. Rename atómico a `out_dir`                                 (1.0)
"""

import json
import math
import re
import shutil
import subprocess
import tempfile
import time
import xml.etree.ElementTree as ET
from pathlib import Path

from app.engine.sumo_tools import binary, tool
from app.zonebuild import BuildProgress, ZoneBuildError, ZoneBuildResult, ZoneBuildSpec
from app.zonebuild.export import export_zone_files
from app.zonebuild.netio import area_km2
from app.zonebuild.sectra import (
    DEFAULT_SCALE,
    cleanup_candidates,
    filter_bbox,
    make_candidates,
    match_edges,
    sample_routes,
    strip_header,
    write_counts,
)

def _window_s() -> int:
    """La demanda debe cubrir calentamiento + medición + margen del motor (APP_SIM_*): 3.600 s por defecto."""
    from app.config import get_settings

    st = get_settings()
    return st.sim_warmup_s + st.sim_duration_s + st.sim_cooldown_s


DURATION_S = _window_s()


def _window_text() -> str:
    from app.config import get_settings

    st = get_settings()
    return (
        f"Punta mañana: {st.sim_warmup_s // 60} min de calentamiento sin medir + {st.sim_duration_s // 60} min medidos, "
        f"promedio de {st.sim_replications} réplicas SUMO con intervalo de confianza 95 %."
    )
CARS_CANDIDATES_PER_HOUR = 30000
BUSES_PER_HOUR = 60
SEED = 42
# Escalas sobre SECTRA que se prueban, de mayor a menor. 0,4 es la más alta que Providencia sostiene una hora sin
# una fila que crece sin fin (docs/faq.md §4); se baja si la red de la zona no absorbe la demanda.
SCALES = (0.4, 0.33, 0.25, 0.2)
MIN_INSERTED_PCT = 92.0  # % de autos que logran entrar a la red en 15 min
MAX_TELEPORT_PCT = 3.0
PROBE_TIMEOUT_S = 240
MIN_CALIBRATED_CARS = 50
# Sin flujos SECTRA en la zona (la capa no tiene datos en La Florida, Puente Alto, Peñalolén, El Bosque, San
# Bernardo y La Cisterna): demanda sintética con randomTrips, autos/hora por km², bajando si la red no la absorbe.
SYNTH_CARS_PER_HOUR_KM2 = 6000
SYNTH_FACTORS = (1.0, 0.75, 0.5, 0.35)  # menos autos que esto: la zona no sirve para comparar escenarios
GENERIC_NAME = re.compile(r"^\s*(|zona|nueva zona|zona explorada|zone|explored|sin nombre)\s*$", re.I)


def center_of(bbox) -> tuple[float, float]:
    w, s, e, n = bbox
    return (w + e) / 2, (s + n) / 2


def bbox_around(center: tuple[float, float], side_m: float) -> tuple[float, float, float, float]:
    """bbox cuadrado de `side_m` metros de lado centrado en (lon, lat)."""
    lon, lat = center
    dlat = side_m / 2 / 111_320
    dlon = side_m / 2 / (111_320 * math.cos(math.radians(lat)))
    return (round(lon - dlon, 6), round(lat - dlat, 6), round(lon + dlon, 6), round(lat + dlat, 6))


def bbox_side_m(bbox) -> tuple[float, float]:
    """(ancho, alto) en metros."""
    w, s, e, n = bbox
    return (e - w) * 111_320 * math.cos(math.radians((s + n) / 2)), (n - s) * 111_320


def bbox_inside(bbox, outer) -> bool:
    return outer[0] <= bbox[0] and outer[1] <= bbox[1] and bbox[2] <= outer[2] and bbox[3] <= outer[3]


def read_city(city_dir: Path) -> dict:
    try:
        return json.loads((Path(city_dir) / "city.json").read_text())
    except (OSError, ValueError) as exc:
        raise ZoneBuildError("BUILD_FAILED", f"La red ciudad no está disponible: {exc}") from exc


def check_in_city(bbox, city: dict) -> None:
    cx, cy = center_of(bbox)
    w, s, e, n = city["bbox"]
    if not (w <= cx <= e and s <= cy <= n):
        raise ZoneBuildError("OUTSIDE_CITY", "El punto está fuera de Santiago urbano.")


def _streets(city_dir: Path):
    path = Path(city_dir) / "streets.jsonl"
    if not path.exists():
        return
    with path.open() as f:
        for line in f:
            yield json.loads(line)


def zone_streets(city_dir: Path, bbox, radius_m: float | None = None) -> list[dict]:
    """Calles del índice cuyo centro cae en el bbox (o a `radius_m` del centro del bbox)."""
    w, s, e, n = bbox
    cx, cy = center_of(bbox)
    kx, ky = 111_320 * math.cos(math.radians(cy)), 111_320
    out = []
    for st in _streets(city_dir):
        lon, lat = st["center"]
        if radius_m is None:
            if w <= lon <= e and s <= lat <= n:
                out.append(st)
        elif math.hypot((lon - cx) * kx, (lat - cy) * ky) <= radius_m:
            out.append(st)
    return out


def main_street_and_comuna(city_dir: Path, bbox) -> tuple[str | None, str | None]:
    """(calle principal, comuna) de un bbox: calle con más pistas cerca del centro; comuna más frecuente."""
    near = zone_streets(city_dir, bbox, radius_m=400) or zone_streets(city_dir, bbox)
    inside = zone_streets(city_dir, bbox) or near
    street = None
    if near:
        best = max(near, key=lambda s: (s["lanes"], s["speed_kmh"], s["length_m"]))
        street = best["name"]
    counts: dict[str, int] = {}
    for st in inside:
        if st.get("comuna"):
            counts[st["comuna"]] = counts.get(st["comuna"], 0) + 1
    comuna = max(counts, key=counts.get) if counts else None
    return street, comuna


def default_zone_name(city_dir: Path, bbox, given: str | None = None) -> str:
    """Nombre del spec si es útil; si no, «<calle principal> · <comuna>» (con lo que haya)."""
    if given and not GENERIC_NAME.match(given):
        return given.strip()
    street, comuna = main_street_and_comuna(city_dir, bbox)
    parts = [p for p in (street, comuna) if p]
    return " · ".join(parts) if parts else "Zona de Santiago"


def zone_meta(
    spec: ZoneBuildSpec, name: str, comuna: str | None, km2: float, cars: int, scale: float = DEFAULT_SCALE,
    synthetic: bool = False,
) -> dict:
    """zone.json: mismas claves que providencia-oriente; los supuestos nombran la zona."""
    where = f"la comuna de {comuna} (Gran Santiago)" if comuna else "el Gran Santiago"
    area = f"{km2:.1f}".replace(".", ",")
    return {
        "id": spec.zone_id,
        "name": name,
        "description": f"Zona de ~{area} km² en {where}, recortada de la red vial de Santiago urbano (OpenStreetMap).",
        "demand_profile": "Punta mañana (demanda sintética: SECTRA sin datos aquí)" if synthetic else "Punta mañana (flujos SECTRA escalados)",
        "bbox": [round(v, 6) for v in spec.bbox],
        "center": [round(c, 6) for c in center_of(spec.bbox)],
        "demand_window_s": DURATION_S,  # si la ventana del motor crece, la zona explorada se reconstruye
        "assumptions": [
            f"Red vial de OpenStreetMap (© colaboradores de OpenStreetMap, ODbL): zona de ~{area} km² en {where}.",
            (
                "Demanda SINTÉTICA (sin calibrar): la capa SECTRA no tiene flujos en esta zona, así que los viajes se "
                f"generan al azar sobre la red (~{cars} autos en {DURATION_S // 60} min, ajustados a lo que la red absorbe). Los "
                "volúmenes son mucho menos confiables que en las zonas calibradas."
            ) if synthetic else (
                "Demanda calibrada con flujos SECTRA (Observatorio de Ciudades UC, CC BY-NC 4.0), que son estimaciones de "
                f"capacidad, no conteos observados; escala {str(scale).replace('.', ',')} (se baja desde 0,4 hasta que la red de la zona absorba la demanda; ~{cars} autos en {DURATION_S // 60} min)."
            ),
            "Orígenes y destinos de los viajes son estimados.",
            "Semáforos generados por SUMO a partir de OSM (fases fijas), no los programas reales de la UOCT.",
            "Solo se simula dentro del borde de la zona: el tráfico que se desvía hacia afuera no se ve.",
            _window_text(),
        ],
        "assumption_limits": [
            "el número de pistas y los giros permitidos dependen de OSM y pueden no coincidir con la demarcación vigente ni con obras en curso.",
            "el volumen absoluto de vehículos es incierto; las cifras sirven para comparar escenarios, no para dimensionar.",
            "las rutas simuladas pueden diferir de las que eligen los conductores reales.",
            "los tiempos de semáforo reales pueden diferir, y cambiarlos en la realidad puede dar otros resultados.",
            "los efectos fuera del borde de la zona (desvíos hacia calles vecinas) no se miden.",
            "no representa otros horarios ni la adaptación de los conductores en días o semanas.",
        ],
    }  # fmt: skip


def _run(cmd: list, what: str) -> str:
    res = subprocess.run([str(c) for c in cmd], capture_output=True, text=True)
    if res.returncode != 0:
        tail = (res.stderr or res.stdout or "").strip().splitlines()[-3:]
        raise ZoneBuildError("BUILD_FAILED", f"{what} falló: {' | '.join(tail)}"[:400])
    return (res.stdout or "") + (res.stderr or "")


def cut_network(city_net: Path, bbox, out_net: Path) -> None:
    """Recorta la red ciudad al bbox conservando IDs, semáforos y nombres; deja solo el componente principal."""
    w, s, e, n = bbox
    _run([
        binary("netconvert"), "--sumo-net-file", city_net, "--output-file", out_net,
        "--keep-edges.in-geo-boundary", f"{w},{s},{e},{n}",
        "--remove-edges.isolated", "--keep-edges.components", "1",
        "--output.street-names", "--output.original-names", "--no-warnings",
    ], "El recorte de la red")  # fmt: skip


def probe_run(zone_dir: Path) -> dict:
    """Simulación de prueba (1 réplica, 900 s): % de autos que logran entrar y % de teleports."""
    stats = zone_dir / "probe_stats.xml"
    cmd = [
        binary("sumo"), "-c", zone_dir / "osm.sumocfg", "--seed", SEED, "--statistic-output", stats,
        "--device.rerouting.probability", 1, "--device.rerouting.period", 60, "--time-to-teleport", 120,
        "--ignore-route-errors", "true", "--no-step-log", "true", "--no-warnings", "true",
    ]  # fmt: skip
    try:
        res = subprocess.run([str(c) for c in cmd], capture_output=True, text=True, timeout=PROBE_TIMEOUT_S)
    except subprocess.TimeoutExpired as exc:
        raise ZoneBuildError("BUILD_FAILED", "La simulación de prueba tardó demasiado: la zona es muy densa.") from exc
    if res.returncode != 0 or not stats.exists():
        raise ZoneBuildError("BUILD_FAILED", f"La simulación de prueba falló: {(res.stderr or res.stdout)[-200:]}")
    root = ET.parse(stats).getroot()
    loaded = int(root.find("vehicles").get("loaded")) or 1
    inserted = int(root.find("vehicles").get("inserted"))
    tele = int(root.find("teleports").get("total"))
    return {"loaded": loaded, "inserted_pct": round(inserted / loaded * 100, 1), "teleport_pct": round(tele / loaded * 100, 1)}


def synthetic_cars(net_path: Path, tmp: Path, cars: Path, per_hour: int) -> None:
    """Demanda de autos al azar (sin calibrar) cuando la zona no tiene flujos SECTRA."""
    try:
        _run(tool("randomTrips.py") + [
            "-n", net_path, "-o", tmp / "cars.trips.xml", "-r", cars, "-b", 0, "-e", DURATION_S,
            "--insertion-rate", per_hour, "--vehicle-class", "passenger", "--prefix", "car",
            "--fringe-factor", 5, "--min-distance", 300, "--lanes", "--seed", SEED, "--validate",
        ], "randomTrips (demanda sintética)")  # fmt: skip
    except ZoneBuildError as exc:
        raise ZoneBuildError("CALIBRATION_FAILED", exc.message) from exc
    (tmp / "cars.trips.xml").unlink(missing_ok=True)


def _count(path: Path, tag: str) -> int:
    return sum(1 for _ in ET.parse(path).getroot().iter(tag))


def build_zone(spec: ZoneBuildSpec, city_dir: Path, out_dir: Path, on_progress: BuildProgress) -> ZoneBuildResult:
    import sumolib

    city_dir, out_dir = Path(city_dir), Path(out_dir)
    city = read_city(city_dir)
    check_in_city(spec.bbox, city)
    city_net, sectra_path = city_dir / "city.net.xml.gz", city_dir / "sectra_flows.geojson"
    if not city_net.exists():
        raise ZoneBuildError("BUILD_FAILED", "Falta city.net.xml.gz: ejecuta scripts/build_city.py")

    stats: dict = {}
    t_all = time.monotonic()
    out_dir.parent.mkdir(parents=True, exist_ok=True)
    tmp = Path(tempfile.mkdtemp(prefix=f".{out_dir.name}.", dir=out_dir.parent))
    try:
        # 1. recorte
        on_progress(0.05, "Recortando la red")
        t0 = time.monotonic()
        net_path = tmp / "net.net.xml.gz"
        cut_network(city_net, spec.bbox, net_path)
        stats["cut_s"] = round(time.monotonic() - t0, 1)
        net = sumolib.net.readNet(str(net_path))
        road_edges = [e for e in net.getEdges(withInternal=False) if e.allows("passenger")]
        if not road_edges:
            raise ZoneBuildError("NO_ROADS", "No hay calles para autos en esa zona.")
        stats["edges"] = len(road_edges)

        # 2. demanda calibrada con SECTRA
        on_progress(0.30, "Calibrando la demanda con SECTRA")
        t0 = time.monotonic()
        assigned = {}
        if sectra_path.exists():
            sectra = filter_bbox(json.loads(sectra_path.read_text()), spec.bbox)
            assigned, mstats = match_edges(net, sectra)
            stats["sectra_features"], stats["sectra_matched"] = mstats["features"], mstats["matched"]
        synthetic = not assigned
        stats["demand"] = "synthetic" if synthetic else "sectra"
        stats["sectra_edges"] = len(assigned)
        counts, cars = tmp / "sectra_counts.xml", tmp / "cars.rou.xml"
        candidates = None
        if not synthetic:
            on_progress(0.40, "Generando rutas candidatas")
            try:
                candidates = make_candidates(net_path, tmp, DURATION_S, CARS_CANDIDATES_PER_HOUR, SEED, log=lambda m: None)
            except subprocess.CalledProcessError as exc:
                raise ZoneBuildError("CALIBRATION_FAILED", f"randomTrips falló: {str(exc.stderr or exc)[-200:]}") from exc

        # buses (opcional: sin edges de bus no hay buses)
        routes = [cars.name]
        buses = tmp / "buses.rou.xml"
        res = subprocess.run([str(c) for c in tool("randomTrips.py") + [
            "-n", net_path, "-o", tmp / "buses.trips.xml", "-r", buses,
            "-b", 0, "-e", DURATION_S, "--insertion-rate", BUSES_PER_HOUR,
            "--vehicle-class", "bus", "--prefix", "bus", "--fringe-factor", 10, "--min-distance", 300,
            "--lanes", "--seed", SEED, "--validate",
        ]], capture_output=True, text=True)  # fmt: skip
        stats["buses"] = 0
        if res.returncode == 0 and buses.exists() and _count(buses, "vehicle") > 0:
            routes.append(buses.name)
            strip_header(buses)
            stats["buses"] = _count(buses, "vehicle")
        (tmp / "buses.trips.xml").unlink(missing_ok=True)
        (tmp / "osm.sumocfg").write_text(f"""<configuration>
    <input>
        <net-file value="{net_path.name}"/>
        <route-files value="{",".join(routes)}"/>
    </input>
    <time>
        <begin value="0"/>
        <end value="{DURATION_S}"/>
    </time>
</configuration>
""")

        # La demanda SECTRA es una estimación por capacidad: si la red no la absorbe (autos que no logran entrar
        # o teleports), se baja la escala hasta que sí. Cada intento = routeSampler + una simulación de prueba.
        scale = DEFAULT_SCALE
        km2 = area_km2(spec.bbox)
        for i, scale in enumerate(SYNTH_FACTORS if synthetic else SCALES):
            if synthetic:
                on_progress(0.45 + 0.07 * i, "Generando demanda sintética (SECTRA sin datos en esta zona)")
                synthetic_cars(net_path, tmp, cars, max(200, int(SYNTH_CARS_PER_HOUR_KM2 * km2 * scale)))
            else:
                on_progress(0.45 + 0.07 * i, f"Calibrando la demanda (escala {scale:g})".replace(".", ","))
                write_counts(assigned, counts, DURATION_S, scale)
                try:
                    sample_routes(candidates, counts, tmp, cars, DURATION_S, SEED, log=lambda m: None)
                except subprocess.CalledProcessError as exc:
                    raise ZoneBuildError("CALIBRATION_FAILED", f"routeSampler falló: {str(exc.stderr or exc)[-200:]}") from exc
            n_cars = _count(cars, "vehicle")
            if n_cars < MIN_CALIBRATED_CARS:
                raise ZoneBuildError("CALIBRATION_FAILED", f"Demanda insuficiente tras calibrar ({n_cars} autos).")
            probe = probe_run(tmp)
            stats["probe"] = probe
            if probe["inserted_pct"] >= MIN_INSERTED_PCT and probe["teleport_pct"] <= MAX_TELEPORT_PCT:
                break
        if not synthetic:
            cleanup_candidates(tmp)
        for leftover in tmp.glob("*.rou.alt.xml"):
            leftover.unlink(missing_ok=True)
        strip_header(cars)
        (tmp / "probe_stats.xml").unlink(missing_ok=True)
        stats["scale"], stats["cars"] = scale, n_cars
        if not synthetic:
            stats["target_cars"] = sum(int(e.get("entered")) for e in ET.parse(counts).getroot().iter("edge"))
        stats["calibrate_s"] = round(time.monotonic() - t0, 1)

        # 4. archivos de la API
        on_progress(0.80, "Exportando el mapa y los semáforos")
        t0 = time.monotonic()
        name = default_zone_name(city_dir, spec.bbox, spec.name)
        _, comuna = main_street_and_comuna(city_dir, spec.bbox)
        n_edges, n_tls = export_zone_files(net_path, tmp, zone_meta(spec, name, comuna, km2, n_cars, scale, synthetic))
        stats["export_s"] = round(time.monotonic() - t0, 1)
        stats["name"], stats["comuna"] = name, comuna

        # 5. atómico: o queda la zona completa o no queda nada
        on_progress(0.97, "Publicando la zona")
        if out_dir.exists():
            shutil.rmtree(out_dir)
        tmp.rename(out_dir)
    except BaseException:
        shutil.rmtree(tmp, ignore_errors=True)
        raise
    stats["total_s"] = round(time.monotonic() - t_all, 1)
    on_progress(1.0, "Listo")
    return ZoneBuildResult(zone_dir=out_dir, edges=n_edges, traffic_lights=n_tls, area_km2=round(km2, 2), stats=stats)
