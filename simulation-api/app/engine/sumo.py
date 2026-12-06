"""Motor SUMO real.

- Un proceso `sumo` por simulación, controlado por TraCI con label propio (permite runs en paralelo).
- Intervenciones aplicadas en t=0 vía TraCI.
- Avanza en bloques para reportar progreso y respetar el timeout.
- Rerouting habilitado: los vehículos se desvían si una ruta empeora (efectos secundarios reales).
- Replicaciones: cada simulación corre N veces con semillas distintas (en paralelo) y se promedia.
  Con la red saturada SUMO es caótico: un cambio de 1 s en un semáforo mueve las métricas ±4% y
  "empeora" calles al azar. Promediar semillas separa el efecto real del ruido.
- Mismas semillas en todos los runs: baseline y propuesto son comparables.
- Ventana de medición: la red parte vacía, así que los primeros `warmup_s` no se miden (calentamiento).
  Se miden los viajes cuya salida programada cae en [warmup, warmup + duration) y se sigue simulando
  `cooldown_s` más (con demanda) para que esos viajes alcancen a terminar. Así el promedio no excluye
  justo los viajes largos y las filas alcanzan su régimen de punta.
- Por réplica se guardan las métricas (`replicate_metrics`): la comparación calcula intervalos de
  confianza con la diferencia pareada por semilla.

Red de cada zona: <sumo_root>/<zone_id>/osm.sumocfg (zonas prioritarias, scripts/build_zone.py) o
<data_dir>/zones/<zone_id>/osm.sumocfg (zonas exploradas: archivos de API y SUMO juntos en la misma carpeta).
"""

import hashlib
import logging
import shutil
import subprocess
import threading
import time
import xml.etree.ElementTree as ET
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from uuid import uuid4

from app.engine.base import ProgressCallback, SimulationEngine, SimulationError, SimulationOutput, SimulationSpec
from app.engine.sumo_tools import binary, sumo_home
from app.metrics import build_metric
from app.schemas import (
    BusLaneIntervention,
    EdgeMetrics,
    Intervention,
    LaneClosureIntervention,
    SpeedLimitIntervention,
    TrafficLightTimingIntervention,
)

log = logging.getLogger(__name__)

SEED = 42
PROGRESS_CHUNKS = 20
# traci.start elige un puerto libre y luego conecta: en paralelo dos hilos pueden tomar el mismo puerto.
_START_LOCK = threading.Lock()
START_ATTEMPTS = 3


class SumoEngine(SimulationEngine):
    def __init__(self, sumo_root: Path, timeout_s: float = 180, keep_outputs: bool = False, replications: int = 1,
                 warmup_s: int = 0, cooldown_s: int = 0, explored_root: Path | None = None):  # fmt: skip
        sumo_home()  # fija SUMO_HOME si viene del paquete pip
        self.sumo_root = Path(sumo_root)
        self.explored_root = Path(explored_root) if explored_root else None  # <data_dir>/zones
        self.timeout_s = timeout_s
        self.replications = max(1, replications)
        self.warmup_s = max(0, warmup_s)
        self.cooldown_s = max(0, cooldown_s)
        self._departs: dict[str, tuple] = {}
        self.keep_outputs = keep_outputs  # True para depurar: deja los XML en sim-data/zones/<id>/runs/
        self._edge_speeds: dict[str, dict[str, float]] = {}
        self._fp_cache: dict[str, tuple] = {}

    def config_path(self, zone_id: str) -> Path:
        cfg = self.sumo_root / zone_id / "osm.sumocfg"
        if not cfg.exists() and self.explored_root is not None:
            explored = self.explored_root / zone_id / "osm.sumocfg"
            if explored.exists():
                return explored
        return cfg

    def has_zone(self, zone_id: str) -> bool:
        return self.config_path(zone_id).exists()

    def fingerprint(self, zone_id: str) -> str:
        """Hash de sumocfg + red + rutas: cambia si se regenera o recalibra la zona."""
        cfg = self.config_path(zone_id)
        if not cfg.exists():
            return "sumo-missing"
        root = ET.parse(cfg).getroot()
        files = [cfg]
        net = root.find("input/net-file")
        if net is not None:
            files.append(cfg.parent / net.get("value"))
        routes = root.find("input/route-files")
        if routes is not None:
            files += [cfg.parent / r.strip() for r in routes.get("value").split(",") if r.strip()]
        key = tuple((str(f), f.stat().st_mtime_ns, f.stat().st_size) for f in files if f.exists())
        if self._fp_cache.get(zone_id, (None,))[0] != key:
            h = hashlib.sha1(
                f"seed={SEED};reps={self.replications};warmup={self.warmup_s};cooldown={self.cooldown_s};trips=v2".encode()
            )
            for f in files:
                if f.exists():
                    h.update(f.read_bytes())
            self._fp_cache[zone_id] = (key, f"sumo-{h.hexdigest()[:12]}")
        return self._fp_cache[zone_id][1]

    # ---------- Ejecución ----------

    def run(self, spec: SimulationSpec, on_progress: ProgressCallback) -> SimulationOutput:
        n = self.replications
        if n == 1:
            out = self._run_once(spec, SEED, on_progress)
            out.window = self.window(spec)
            return out
        progress = [0.0] * n
        lock = threading.Lock()

        def report(i: int, p: float) -> None:
            with lock:  # las réplicas reportan desde hilos distintos; el callback no tiene por qué ser thread-safe
                progress[i] = p
                on_progress(sum(progress) / n)

        with ThreadPoolExecutor(n) as pool:
            futures = [
                pool.submit(self._run_once, spec, SEED + i, lambda p, i=i: report(i, p)) for i in range(n)
            ]
            outputs = [f.result() for f in futures]  # si una réplica falla, falla el run
        out = _average(outputs)
        out.window = self.window(spec)
        return out

    def window(self, spec: SimulationSpec) -> dict[str, int]:
        return {"warmup_s": self.warmup_s, "measure_s": spec.duration_s, "cooldown_s": self.cooldown_s}

    def _run_once(self, spec: SimulationSpec, seed: int, on_progress: ProgressCallback) -> SimulationOutput:
        import traci

        cfg = self.config_path(spec.zone_id)
        if not cfg.exists():
            raise SimulationError(f"Zone {spec.zone_id} has no SUMO network ({cfg})")

        window = (self.warmup_s, self.warmup_s + spec.duration_s)
        end = window[1] + self.cooldown_s
        run_dir = cfg.parent / "runs" / f"{spec.scenario_id}-s{seed}-{uuid4().hex[:6]}"
        run_dir.mkdir(parents=True, exist_ok=True)
        out = {name: run_dir / f"{name}.xml" for name in ("tripinfo", "queue", "edges", "stats")}
        additional = run_dir / "additional.xml"
        additional.write_text(
            f'<additional><edgeData id="edges" file="{out["edges"].name}" begin="{window[0]}" '
            f'end="{window[1]}" excludeEmpty="true"/></additional>'
        )

        cmd = [
            binary("sumo"), "-c", str(cfg),
            "--begin", "0", "--end", str(end),
            "--seed", str(seed),
            "--tripinfo-output", str(out["tripinfo"]),
            "--queue-output", str(out["queue"]),
            "--statistic-output", str(out["stats"]),
            "--additional-files", str(additional),
            "--device.emissions.probability", "1",
            "--device.rerouting.probability", "1",
            "--device.rerouting.period", "60",
            "--time-to-teleport", "120",
            "--ignore-route-errors", "true",  # cerrar una pista puede invalidar rutas: no abortar
            "--no-step-log", "true",
            "--no-warnings", "true",
        ]  # fmt: skip

        label = f"run-{uuid4().hex[:8]}"
        started = time.monotonic()
        try:
            self._simulate(traci, cmd, label, end, on_progress, started, run_dir / "sumo.log", spec.interventions)
            output = self._parse_outputs(spec.zone_id, cfg, out, seed, window)
            log.info(
                "SUMO run %s/%s seed=%s done in %.1fs (teleports=%s)",
                spec.zone_id, spec.scenario_id, seed, time.monotonic() - started, _teleports(out["stats"]),
            )  # fmt: skip
            return output
        finally:
            if not self.keep_outputs:
                shutil.rmtree(run_dir, ignore_errors=True)

    def _simulate(self, traci, cmd: list, label: str, end: float, on_progress: ProgressCallback,
                  started: float, log_file: Path, interventions: list[Intervention]) -> None:  # fmt: skip
        conn, proc = _start(traci, cmd, label, log_file)
        closed = False
        try:
            _apply_interventions(conn, interventions)
            for i in range(1, PROGRESS_CHUNKS + 1):
                conn.simulationStep(end * i / PROGRESS_CHUNKS)
                on_progress(i / PROGRESS_CHUNKS)
                if time.monotonic() - started > self.timeout_s:
                    raise SimulationError(f"Simulation exceeded {self.timeout_s:g}s", code="SIMULATION_TIMEOUT")
        except traci.FatalTraCIError as exc:
            closed = True
            raise SimulationError(f"SUMO aborted: {exc}") from exc
        except traci.TraCIException as exc:
            raise SimulationError(f"TraCI error: {exc}") from exc
        finally:
            if not closed:
                try:
                    conn.close()  # espera a que SUMO escriba los outputs
                except Exception:
                    log.exception("Error closing SUMO connection %s", label)
            if proc.poll() is None:
                try:
                    proc.wait(timeout=30)
                except subprocess.TimeoutExpired:
                    proc.kill()
                    proc.wait()

    # ---------- Outputs -> métricas ----------

    def scheduled_departures(self, cfg: Path, window: tuple[float, float]) -> int:
        """Vehículos de la demanda con salida programada dentro de la ventana (cacheado por archivos)."""
        root = ET.parse(cfg).getroot()
        routes = root.find("input/route-files")
        files = [cfg.parent / r.strip() for r in routes.get("value").split(",") if r.strip()] if routes is not None else []
        key = (tuple((str(f), f.stat().st_mtime_ns) for f in files if f.exists()), window)
        if self._departs.get(str(cfg), (None,))[0] != key:
            n = 0
            for f in files:
                for _, el in ET.iterparse(f):
                    if el.tag in ("vehicle", "trip") and window[0] <= float(el.get("depart", -1)) < window[1]:
                        n += 1
                    if el.tag in ("vehicle", "trip"):
                        el.clear()
            self._departs[str(cfg)] = (key, n)
        return self._departs[str(cfg)][1]

    def _parse_outputs(
        self, zone_id: str, cfg: Path, out: dict[str, Path], seed: int = SEED, window: tuple[float, float] | None = None
    ) -> SimulationOutput:
        """Métricas de los viajes con salida programada en `window`.

        Tiempo de viaje = desde la salida programada hasta la llegada (incluye la espera para entrar a la red:
        si una medida bloquea los accesos, ese costo no desaparece del promedio). Lo mismo para la demora.
        """
        lo, hi = window if window is not None else (0.0, float("inf"))
        durations, waits, speeds, co2_mg = [], [], [], 0.0
        trips: dict[str, list] = {}
        for _, el in ET.iterparse(out["tripinfo"]):
            if el.tag == "tripinfo":
                delay = float(el.get("departDelay", 0))
                scheduled = float(el.get("depart")) - delay
                if not lo <= scheduled < hi:
                    el.clear()
                    continue
                d = float(el.get("duration")) + delay
                durations.append(d)
                # Registro compacto por viaje para la comparación pareada (mismo vehículo en ambos runs).
                lane = el.get("departLane", "")
                trips[el.get("id")] = [
                    round(d, 1),
                    "b" if "bus" in el.get("vType", "") else "c",
                    lane.rsplit("_", 1)[0] if "_" in lane else lane,
                ]
                waits.append(float(el.get("waitingTime")) + delay)
                if d > 0:
                    speeds.append(float(el.get("routeLength")) / d * 3.6)
                em = el.find("emissions")
                if em is not None:
                    co2_mg += float(em.get("CO2_abs", 0))
                el.clear()
        if not durations:
            raise SimulationError("No vehicle completed its trip; check the zone demand")

        # Pendientes: viajes programados en la ventana que no llegaron al final (incluye los que ni entraron).
        pending = max(0, self.scheduled_departures(cfg, (lo, hi)) - len(durations)) if window else 0

        step_max_queue = []
        for _, el in ET.iterparse(out["queue"]):
            if el.tag == "data":
                if lo <= float(el.get("timestep", 0)) < hi:
                    lengths = [float(lane.get("queueing_length", 0)) for lane in el.iter("lane")]
                    step_max_queue.append(max(lengths, default=0.0))
                el.clear()

        def mean(xs: list[float]) -> float:
            return sum(xs) / len(xs) if xs else 0.0

        metrics = [
            build_metric("avg_travel_time", mean(durations)),
            build_metric("avg_waiting_time", mean(waits)),
            build_metric("avg_speed", mean(speeds)),
            build_metric("avg_queue_length", mean(step_max_queue)),
            build_metric("max_queue_length", max(step_max_queue, default=0.0)),
            build_metric("throughput", len(durations)),
            build_metric("pending_trips", pending),
            build_metric("co2_total", co2_mg / 1e6),
        ]
        return SimulationOutput(
            metrics=metrics,
            edge_metrics=self._edge_metrics(zone_id, cfg, out["edges"]),
            trips={seed: trips},
            replicate_metrics={seed: {m.key: m.value for m in metrics}},
        )

    def _edge_metrics(self, zone_id: str, cfg: Path, edges_file: Path) -> list[EdgeMetrics]:
        limits = self._speed_limits(zone_id, cfg)
        result = []
        for _, el in ET.iterparse(edges_file):
            if el.tag == "edge" and el.get("id") in limits and el.get("speed") is not None:
                limit = limits[el.get("id")]
                speed = float(el.get("speed"))
                congestion = max(0.0, min(1.0, 1 - speed / limit)) if limit > 0 else 0.0
                result.append(
                    EdgeMetrics(
                        edge_id=el.get("id"),
                        mean_speed_kmh=round(speed * 3.6, 1),
                        waiting_time_s=round(float(el.get("waitingTime", 0)), 1),
                        congestion=round(congestion, 2),
                        vehicles=int(float(el.get("entered", 0)) + float(el.get("departed", 0))),
                    )
                )
            if el.tag == "interval":
                el.clear()
        return result

    def _speed_limits(self, zone_id: str, cfg: Path) -> dict[str, float]:
        if zone_id not in self._edge_speeds:
            import sumolib

            net_file = ET.parse(cfg).getroot().find("input/net-file").get("value")
            net = sumolib.net.readNet(str(cfg.parent / net_file))
            self._edge_speeds[zone_id] = {e.getID(): e.getSpeed() for e in net.getEdges(withInternal=False)}
        return self._edge_speeds[zone_id]


def _start(traci, cmd: list, label: str, log_file: Path):
    """Lanza SUMO y conecta TraCI. Devuelve (conexión, proceso).

    Lanzamos el proceso nosotros (en vez de traci.start) y guardamos la referencia hasta el final:
    con traci.start, en el segundo lote de runs paralelos SUMO aparecía "terminado" antes de conectar.
    """
    from sumolib.miscutils import getFreeSocketPort

    last: Exception | None = None
    for attempt in range(START_ATTEMPTS):
        lbl = label if attempt == 0 else f"{label}-r{attempt}"
        with _START_LOCK:  # elegir puerto + lanzar + conectar, sin que otro hilo tome el mismo puerto
            port = getFreeSocketPort()
            with open(log_file, "a") as out:
                # close_fds=False => Python usa posix_spawn en vez de fork: en macOS hacer fork de un proceso
                # con hilos y librerías nativas cargadas (PROJ vía sumolib) hacía que el hijo muriera (SIGSEGV)
                proc = subprocess.Popen(
                    [*cmd, "--remote-port", str(port)], stdout=out, stderr=subprocess.STDOUT, close_fds=False
                )
            try:
                return traci.connect(port, numRetries=30, proc=proc, label=lbl), proc
            except Exception as exc:  # FatalTraCIError / TraCIException
                last = exc
                if proc.poll() is None:
                    proc.kill()
                proc.wait()
                log.warning("SUMO exit code %s", proc.returncode)
        log.warning("SUMO start failed (attempt %d/%d): %s %s", attempt + 1, START_ATTEMPTS, exc_tail(log_file), last)
        time.sleep(0.5)
    raise SimulationError(f"SUMO failed to start: {last} {exc_tail(log_file)}") from last


def exc_tail(log_file: Path, n: int = 300) -> str:
    try:
        return log_file.read_text()[-n:].strip()
    except OSError:
        return ""


def _apply_interventions(conn, interventions: list[Intervention]) -> None:
    for iv in interventions:
        match iv:
            case SpeedLimitIntervention(params=p):
                for edge_id in p.edge_ids:
                    conn.edge.setMaxSpeed(edge_id, p.speed_kmh / 3.6)
            case LaneClosureIntervention(params=p):
                conn.lane.setDisallowed(f"{p.edge_id}_{p.lane_index}", ["all"])
            case BusLaneIntervention(params=p):
                conn.lane.setAllowed(f"{p.edge_id}_{p.lane_index}", ["bus"])
            case TrafficLightTimingIntervention(params=p):
                current = conn.trafficlight.getProgram(p.tls_id)
                logics = conn.trafficlight.getAllProgramLogics(p.tls_id)
                logic = next((lg for lg in logics if lg.programID == current), logics[0])
                for ph in p.phase_durations:
                    phase = logic.phases[ph.index]
                    phase.duration = phase.minDur = phase.maxDur = ph.duration_s
                conn.trafficlight.setProgramLogic(p.tls_id, logic)


def _average(outputs: list[SimulationOutput]) -> SimulationOutput:
    """Promedio de las réplicas: métricas globales y por calle (calles ausentes en una réplica cuentan como vacías)."""
    n = len(outputs)
    metrics = [
        build_metric(m.key, sum(o.metrics[i].value for o in outputs) / n) for i, m in enumerate(outputs[0].metrics)
    ]
    acc: dict[str, list[EdgeMetrics]] = {}
    for o in outputs:
        for e in o.edge_metrics:
            acc.setdefault(e.edge_id, []).append(e)
    edges = []
    for edge_id, items in acc.items():
        k = len(items)
        edges.append(
            EdgeMetrics(
                edge_id=edge_id,
                mean_speed_kmh=round(sum(e.mean_speed_kmh for e in items) / k, 1),
                waiting_time_s=round(sum(e.waiting_time_s for e in items) / k, 1),
                congestion=round(sum(e.congestion for e in items) / k, 2),
                vehicles=round(sum(e.vehicles for e in items) / n),
            )
        )
    trips: dict[int, dict[str, list]] = {}
    replicates: dict[int, dict[str, float]] = {}
    for o in outputs:
        trips.update(o.trips or {})  # una entrada por semilla
        replicates.update(o.replicate_metrics or {})
    return SimulationOutput(metrics=metrics, edge_metrics=edges, trips=trips or None, replicate_metrics=replicates or None)


def _teleports(stats_file: Path) -> str:
    try:
        tp = ET.parse(stats_file).getroot().find("teleports")
        return tp.get("total") if tp is not None else "?"
    except (ET.ParseError, FileNotFoundError):
        return "?"
