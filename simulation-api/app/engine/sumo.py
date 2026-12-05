"""Motor SUMO (pendiente). Ver docs/sumo-getting-started.md.

Plan de implementación:
0. Red de cada zona en sumo_root/<zone_id>/osm.sumocfg (spec.zone_id).
1. Un subproceso por simulación (libsumo no soporta 2 simulaciones en el mismo proceso).
2. Iniciar con: sumo -c osm.sumocfg --end <duration> --tripinfo-output ... --summary-output ...
   --device.emissions.probability 1 --time-to-teleport 120 (+ edgeData para métricas por calle).
3. En t=0 aplicar intervenciones vía TraCI:
   - SPEED_LIMIT          -> traci.edge.setMaxSpeed(edge, kmh / 3.6)
   - LANE_CLOSURE         -> traci.lane.setDisallowed(f"{edge}_{i}", ["all"])
   - BUS_LANE             -> traci.lane.setAllowed(f"{edge}_{i}", ["bus"])
   - TRAFFIC_LIGHT_TIMING -> getAllProgramLogics + modificar phases[i].duration + setProgramLogic
4. Avanzar con simulationStep() reportando on_progress(t / duration).
5. Parsear tripinfo.xml / summary.xml / queue output -> build_metric(...) con TODAS las keys de
   app/metrics.py (avg_speed = routeLength/duration; pending_trips = loaded - arrived en summary).
6. edgeData -> EdgeMetrics por calle (congestion = occupancy normalizada).
7. Timeout: matar el subproceso si excede N segundos -> SimulationError(code="SIMULATION_TIMEOUT").
"""

from pathlib import Path

from app.engine.base import ProgressCallback, SimulationEngine, SimulationError, SimulationOutput, SimulationSpec


class SumoEngine(SimulationEngine):
    def __init__(self, sumo_root: Path):
        self.sumo_root = sumo_root

    def run(self, spec: SimulationSpec, on_progress: ProgressCallback) -> SimulationOutput:
        raise SimulationError("SUMO engine not implemented yet")
