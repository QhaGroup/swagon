"""Modelos de la API. Deben coincidir con openapi.yaml (contrato con frontend / IA)."""

from datetime import datetime
from enum import StrEnum
from typing import Annotated, Literal, Union

from pydantic import BaseModel, Field, TypeAdapter

# ---------- Intervenciones ----------


class InterventionTypeEnum(StrEnum):
    SPEED_LIMIT = "SPEED_LIMIT"
    LANE_CLOSURE = "LANE_CLOSURE"
    BUS_LANE = "BUS_LANE"
    TRAFFIC_LIGHT_TIMING = "TRAFFIC_LIGHT_TIMING"


class SpeedLimitParams(BaseModel):
    edge_ids: list[str] = Field(min_length=1)
    speed_kmh: float = Field(ge=10, le=120)


class LaneParams(BaseModel):
    edge_id: str
    lane_index: int = Field(ge=0, description="0 = pista derecha (convención SUMO)")


class PhaseDuration(BaseModel):
    index: int = Field(ge=0)
    duration_s: float = Field(ge=3, le=180)


class TrafficLightTimingParams(BaseModel):
    tls_id: str
    phase_durations: list[PhaseDuration] = Field(min_length=1)


class _InterventionBase(BaseModel):
    summary: str | None = Field(default=None, description="Generado por el backend")


class SpeedLimitIntervention(_InterventionBase):
    type: Literal["SPEED_LIMIT"] = "SPEED_LIMIT"
    params: SpeedLimitParams


class LaneClosureIntervention(_InterventionBase):
    type: Literal["LANE_CLOSURE"] = "LANE_CLOSURE"
    params: LaneParams


class BusLaneIntervention(_InterventionBase):
    type: Literal["BUS_LANE"] = "BUS_LANE"
    params: LaneParams


class TrafficLightTimingIntervention(_InterventionBase):
    type: Literal["TRAFFIC_LIGHT_TIMING"] = "TRAFFIC_LIGHT_TIMING"
    params: TrafficLightTimingParams


Intervention = Annotated[
    Union[
        SpeedLimitIntervention,
        LaneClosureIntervention,
        BusLaneIntervention,
        TrafficLightTimingIntervention,
    ],
    Field(discriminator="type"),
]
InterventionList = TypeAdapter(list[Intervention])


class InterventionType(BaseModel):
    type: InterventionTypeEnum
    label: str
    description: str
    target_kind: Literal["edge", "traffic_light"]


# ---------- Semáforos ----------


class Phase(BaseModel):
    index: int
    duration_s: float
    state: str
    description: str | None = None


class TrafficLight(BaseModel):
    id: str
    name: str | None = None
    cycle_seconds: float
    phases: list[Phase]


# ---------- Métricas ----------


class Metric(BaseModel):
    key: str
    label: str
    unit: str
    value: float
    better: Literal["lower", "higher"]


class EdgeMetrics(BaseModel):
    edge_id: str
    mean_speed_kmh: float
    waiting_time_s: float
    congestion: float = Field(ge=0, le=1)


# ---------- Runs ----------


class RunStatus(StrEnum):
    PENDING = "PENDING"
    RUNNING = "RUNNING"
    DONE = "DONE"
    FAILED = "FAILED"


class RunError(BaseModel):
    code: Literal["SIMULATION_FAILED", "SIMULATION_TIMEOUT", "INTERNAL_ERROR"]
    message: str


class RunSummary(BaseModel):
    id: str
    status: RunStatus


class Run(BaseModel):
    id: str
    scenario_id: str
    status: RunStatus
    progress: float
    created_at: datetime
    started_at: datetime | None = None
    finished_at: datetime | None = None
    error: RunError | None = None
    metrics: list[Metric] | None = None


class StartRunRequest(BaseModel):
    force: bool = False


# ---------- Escenarios ----------


class CreateScenarioRequest(BaseModel):
    name: str = Field(min_length=1, max_length=100)
    description: str | None = None
    interventions: list[Intervention] = Field(min_length=1)


class Scenario(BaseModel):
    id: str
    name: str
    description: str | None = None
    is_baseline: bool
    baseline_scenario_id: str | None = None
    interventions: list[Intervention]
    latest_run: RunSummary | None = None
    created_at: datetime


# ---------- Comparación ----------


class ComparisonMetric(BaseModel):
    key: str
    label: str
    unit: str
    better: Literal["lower", "higher"]
    baseline: float
    proposed: float
    delta: float
    delta_pct: float | None
    improved: bool


class ComparisonScenario(BaseModel):
    id: str
    name: str
    interventions: list[Intervention]


class Comparison(BaseModel):
    scenario: ComparisonScenario
    baseline_run_id: str
    proposed_run_id: str
    metrics: list[ComparisonMetric]
