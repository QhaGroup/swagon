"""Motor SUMO (pendiente). Ver docs/sumo-getting-started.md.

Plan de implementación:
1. Un subproceso por simulación (libsumo no soporta 2 simulaciones en el mismo proceso).
2. Iniciar con: sumo -c osm.sumocfg --end <duration> --tripinfo-output ... --summary-output ...
   --device.emissions.probability 1 --time-to-teleport 120 (+ edgeData para métricas por calle).
3. En t=0 aplicar intervenciones vía TraCI:
   - SPEED_LIMIT          -> traci.edge.setMaxSpeed(edge, kmh / 3.6)
   - LANE_CLOSURE         -> traci.lane.setDisallowed(f"{edge}_{i}", ["all"])
   - BUS_LANE             -> traci.lane.setAllowed(f"{edge}_{i}", ["bus"])
   - TRAFFIC_LIGHT_TIMING -> getAllProgramLogics + modificar phases[i].duration + setProgramLogic
4. Avanzar con simulationStep() reportando on_progress(t / duration).
5. Parsear tripinfo.xml / summary.xml -> build_metric(...) con las keys de app/metrics.py.
"""

from pathlib import Path

from app.engine.base import ProgressCallback, SimulationEngine, SimulationError, SimulationOutput, SimulationSpec


class SumoEngine(SimulationEngine):
    def __init__(self, sumo_dir: Path):
        self.sumo_dir = sumo_dir

    def run(self, spec: SimulationSpec, on_progress: ProgressCallback) -> SimulationOutput:
        raise SimulationError("SUMO engine not implemented yet")
