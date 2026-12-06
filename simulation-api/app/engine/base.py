"""Abstracción del motor de simulación. El resto del backend no conoce detalles de SUMO."""

from abc import ABC, abstractmethod
from collections.abc import Callable
from dataclasses import dataclass, field
from typing import Literal

from app.schemas import EdgeMetrics, Intervention, Metric

ProgressCallback = Callable[[float], None]


@dataclass(frozen=True)
class SimulationSpec:
    scenario_id: str
    zone_id: str
    interventions: list[Intervention]
    duration_s: int  # ventana de medición (el motor puede agregar calentamiento antes y margen después)


@dataclass
class SimulationOutput:
    metrics: list[Metric]
    edge_metrics: list[EdgeMetrics] = field(default_factory=list)
    # Viajes completados por semilla: {semilla: {veh_id: [duración_s, "c"|"b", calle_origen]}}.
    # Se guardan por semilla porque la comparación empareja baseline-42 con propuesto-42, etc.
    trips: dict[int, dict[str, list]] | None = None
    # Métricas de cada réplica: {semilla: {key: valor}}. Permiten intervalos de confianza pareados por semilla.
    replicate_metrics: dict[int, dict[str, float]] | None = None
    # Ventana efectivamente simulada: {"warmup_s", "measure_s", "cooldown_s"}; None si el motor no la define.
    window: dict[str, int] | None = None


class SimulationError(Exception):
    def __init__(self, message: str, code: Literal["SIMULATION_FAILED", "SIMULATION_TIMEOUT"] = "SIMULATION_FAILED"):
        super().__init__(message)
        self.code = code
        self.message = message


class SimulationEngine(ABC):
    def fingerprint(self, zone_id: str) -> str:
        """Identifica los datos de entrada de una zona (red + demanda + motor).

        Si cambia, los resultados cacheados de esa zona dejan de ser válidos.
        """
        return type(self).__name__

    @abstractmethod
    def run(self, spec: SimulationSpec, on_progress: ProgressCallback) -> SimulationOutput:
        """Ejecuta la simulación (bloqueante). Llamar on_progress(0..1) durante la ejecución.

        Lanzar SimulationError ante fallos esperables del simulador.
        """
