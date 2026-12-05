"""Motor SUMO real.

- Un proceso `sumo` por simulación, controlado por TraCI con label propio (permite runs en paralelo).
- Intervenciones aplicadas en t=0 vía TraCI.
- Avanza en bloques para reportar progreso y respetar el timeout.
- Rerouting habilitado: los vehículos se desvían si una ruta empeora (efectos secundarios reales).
- Misma semilla en todos los runs: baseline y propuesto son comparables.

Red de cada zona: <sumo_root>/<zone_id>/osm.sumocfg (generada por scripts/build_zone.py).
"""

import logging
import shutil
import time
import xml.etree.ElementTree as ET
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


class SumoEngine(SimulationEngine):
    def __init__(self, sumo_root: Path, timeout_s: float = 180, keep_outputs: bool = False):
        sumo_home()  # fija SUMO_HOME si viene del paquete pip
        self.sumo_root = Path(sumo_root)
        self.timeout_s = timeout_s
        self.keep_outputs = keep_outputs  # True para depurar: deja los XML en sim-data/zones/<id>/runs/
        self._edge_speeds: dict[str, dict[str, float]] = {}

    def config_path(self, zone_id: str) -> Path:
        return self.sumo_root / zone_id / "osm.sumocfg"

    def has_zone(self, zone_id: str) -> bool:
        return self.config_path(zone_id).exists()

    # ---------- Ejecución ----------

    def run(self, spec: SimulationSpec, on_progress: ProgressCallback) -> SimulationOutput:
        import traci

        cfg = self.config_path(spec.zone_id)
        if not cfg.exists():
            raise SimulationError(f"Zone {spec.zone_id} has no SUMO network ({cfg})")

        run_dir = cfg.parent / "runs" / f"{spec.scenario_id}-{uuid4().hex[:6]}"
        run_dir.mkdir(parents=True, exist_ok=True)
        out = {name: run_dir / f"{name}.xml" for name in ("tripinfo", "summary", "queue", "edges", "stats")}
        additional = run_dir / "additional.xml"
        additional.write_text(
            f'<additional><edgeData id="edges" file="{out["edges"].name}" begin="0" '
            f'end="{spec.duration_s}" excludeEmpty="true"/></additional>'
        )

        cmd = [
            binary("sumo"), "-c", str(cfg),
            "--begin", "0", "--end", str(spec.duration_s),
            "--seed", str(SEED),
            "--tripinfo-output", str(out["tripinfo"]),
            "--summary-output", str(out["summary"]),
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
            self._simulate(traci, cmd, label, spec, on_progress, started)
            output = self._parse_outputs(spec.zone_id, cfg, out)
            log.info(
                "SUMO run %s/%s done in %.1fs (teleports=%s)",
                spec.zone_id, spec.scenario_id, time.monotonic() - started, _teleports(out["stats"]),
            )  # fmt: skip
            return output
        finally:
            if not self.keep_outputs:
                shutil.rmtree(run_dir, ignore_errors=True)

    def _simulate(self, traci, cmd: list, label: str, spec: SimulationSpec, on_progress: ProgressCallback,
                  started: float) -> None:  # fmt: skip
        try:
            traci.start(cmd, label=label)
        except Exception as exc:
            raise SimulationError(f"SUMO failed to start: {exc}") from exc
        conn = traci.getConnection(label)
        closed = False
        try:
            _apply_interventions(conn, spec.interventions)
            for i in range(1, PROGRESS_CHUNKS + 1):
                conn.simulationStep(spec.duration_s * i / PROGRESS_CHUNKS)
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

    # ---------- Outputs -> métricas ----------

    def _parse_outputs(self, zone_id: str, cfg: Path, out: dict[str, Path]) -> SimulationOutput:
        durations, waits, speeds, co2_mg = [], [], [], 0.0
        for _, el in ET.iterparse(out["tripinfo"]):
            if el.tag == "tripinfo":
                d = float(el.get("duration"))
                durations.append(d)
                waits.append(float(el.get("waitingTime")))
                if d > 0:
                    speeds.append(float(el.get("routeLength")) / d * 3.6)
                em = el.find("emissions")
                if em is not None:
                    co2_mg += float(em.get("CO2_abs", 0))
                el.clear()
        if not durations:
            raise SimulationError("No vehicle completed its trip; check the zone demand")

        last_step = None
        for _, el in ET.iterparse(out["summary"]):
            if el.tag == "step":
                last_step = dict(el.attrib)
                el.clear()
        pending = int(last_step.get("running", 0)) + int(last_step.get("waiting", 0)) if last_step else 0

        step_max_queue = []
        for _, el in ET.iterparse(out["queue"]):
            if el.tag == "data":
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
        return SimulationOutput(metrics=metrics, edge_metrics=self._edge_metrics(zone_id, cfg, out["edges"]))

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


def _teleports(stats_file: Path) -> str:
    try:
        tp = ET.parse(stats_file).getroot().find("teleports")
        return tp.get("total") if tp is not None else "?"
    except (ET.ParseError, FileNotFoundError):
        return "?"
