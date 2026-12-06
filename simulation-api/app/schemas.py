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


Level = Literal["low", "medium", "high"]


class InterventionType(BaseModel):
    type: InterventionTypeEnum
    label: str
    description: str
    target_kind: Literal["edge", "traffic_light"]
    complexity: Level = Field(description="Complejidad de implementación en terreno")


# ---------- Zonas ----------


class GeoJsonPolygon(BaseModel):
    type: Literal["Polygon"] = "Polygon"
    coordinates: list[list[list[float]]] = Field(
        description="Anillos [lon, lat]; el primero es el borde exterior, cerrado (primer punto = último)"
    )


class ZoneBuildFailure(BaseModel):
    code: Literal["OUTSIDE_CITY", "NO_ROADS", "CALIBRATION_FAILED", "BUILD_FAILED", "INTERNAL_ERROR"]
    message: str


class ZoneBuild(BaseModel):
    """Avance de la construcción de una zona explorada."""

    progress: float = Field(ge=0, le=1)
    stage: str | None = Field(default=None, description="Etapa legible: 'Recortando red', 'Calibrando demanda', ...")
    error: ZoneBuildFailure | None = None
    started_at: datetime | None = None
    finished_at: datetime | None = None


class ZoneInfo(BaseModel):
    id: str
    name: str
    description: str | None = None
    demand_profile: str = Field(description="Perfil de demanda simulado, ej: 'Punta mañana 08:00-09:00'")
    bbox: list[float] = Field(min_length=4, max_length=4, description="[min_lon, min_lat, max_lon, max_lat]")
    center: list[float] = Field(min_length=2, max_length=2, description="[lon, lat]")
    polygon: GeoJsonPolygon = Field(
        description="Área exacta que cubre la simulación; todas las métricas, IC y trip_analysis corresponden a esta área"
    )
    baseline_scenario_id: str
    assumptions: list[str] = Field(
        default_factory=list, description="Supuestos y procedencia de los datos de la zona (lista canónica)"
    )
    kind: Literal["curated", "explored"] = "curated"
    status: Literal["BUILDING", "READY", "FAILED"] = "READY"
    area_km2: float | None = None
    build: ZoneBuild | None = None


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
    controlled_edges: list[str] = Field(default_factory=list, description="Edges que llegan a este semáforo")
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
    vehicles: int = Field(default=0, description="Vehículos que pasaron por la calle en el periodo")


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
    zone_id: str
    name: str = Field(min_length=1, max_length=100)
    description: str | None = None
    interventions: list[Intervention] = Field(min_length=1)


class Scenario(BaseModel):
    id: str
    zone_id: str
    name: str
    description: str | None = None
    is_baseline: bool
    is_preset: bool = Field(default=False, description="Escenario precargado del guion de demo")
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
    ci95_low: float | None = Field(default=None, description="IC 95% de delta (t de Student, pareado por semilla)")
    ci95_high: float | None = None
    significant: bool | None = Field(
        default=None, description="True si el IC 95% excluye el 0; False = no se distingue del ruido"
    )


class EdgeImpact(BaseModel):
    edge_id: str
    name: str | None
    effect: Literal["improved", "worsened"]
    baseline_congestion: float
    proposed_congestion: float
    delta_congestion: float
    baseline_speed_kmh: float
    proposed_speed_kmh: float
    delta_speed_kmh: float
    is_intervened: bool = Field(description="True si la calle fue intervenida directamente")


class ImpactScore(BaseModel):
    score: int = Field(ge=0, le=100, description="50 = neutro, >50 mejora, <50 empeora")
    stars: int = Field(ge=1, le=5)
    complexity: Level
    risk: Level
    worsened_edges: int
    rationale: list[str] = Field(description="Razones legibles del score (deterministas, no IA)")


class TripGroup(BaseModel):
    key: str = Field(description="Identificador del grupo: 'car', 'bus' o 'street:<nombre>'")
    label: str
    paired_trips: int
    median_delta_s: float = Field(description="Mediana de (propuesto - base) en segundos; >0 = empeora")
    mean_delta_s: float = Field(description="Promedio de (propuesto - base) en segundos; >0 = empeora")
    median_delta_pct: float | None = Field(description="Mediana del cambio relativo (%) de cada viaje")
    share_worse: float = Field(description="Fracción (0-1) de viajes que empeoran más de max(15 s, 10%)")
    share_better: float = Field(description="Fracción (0-1) de viajes que mejoran más de max(15 s, 10%)")
    mean_delta_ci95_low_s: float | None = Field(default=None, description="IC 95% de mean_delta_s")
    mean_delta_ci95_high_s: float | None = None
    mean_delta_significant: bool | None = None


class TripAnalysis(BaseModel):
    """Comparación pareada por vehículo: los mismos viajes en baseline y propuesto.

    Corrige el sesgo de composición: el promedio de la zona solo cuenta viajes terminados, así que una
    medida que deja vehículos atascados puede 'mejorar' el promedio (paradoja de Simpson)."""

    paired_trips: int = Field(description="Viajes terminados en ambos escenarios")
    lost_trips: int = Field(description="Terminaban en baseline y ya no terminan en el propuesto")
    new_trips: int = Field(description="No terminaban en baseline y sí en el propuesto")
    median_delta_s: float
    mean_delta_s: float
    median_delta_pct: float | None
    share_worse: float
    share_better: float
    mean_delta_ci95_low_s: float | None = Field(default=None, description="IC 95% de mean_delta_s")
    mean_delta_ci95_high_s: float | None = None
    mean_delta_significant: bool | None = None
    groups: list[TripGroup] = Field(description="Desglose por tipo de vehículo y por calle de origen")
    warnings: list[str] = Field(description="Avisos deterministas sobre el sesgo de los promedios")


class ComparisonScenario(BaseModel):
    id: str
    zone_id: str
    name: str
    interventions: list[Intervention]


class ComparisonMethod(BaseModel):
    replications: int = Field(description="Réplicas (semillas) comunes a baseline y propuesto")
    confidence: float = 0.95
    warmup_s: int
    measure_s: int
    cooldown_s: int


class Comparison(BaseModel):
    scenario: ComparisonScenario
    baseline_run_id: str
    proposed_run_id: str
    metrics: list[ComparisonMetric]
    impact_score: ImpactScore
    edge_impacts: list[EdgeImpact] = Field(
        description="Calles con cambio significativo, ordenadas por magnitud (efectos secundarios incluidos)"
    )
    trip_analysis: TripAnalysis | None = Field(
        default=None, description="Comparación pareada por viaje; null si los runs no guardaron viajes"
    )
    method: ComparisonMethod | None = None


# ---------- Asistente ----------


class AssistantQuestion(BaseModel):
    question: str = Field(min_length=1, max_length=1000)
    zone_id: str
    selected_edge_id: str | None = None
    scenario_id: str | None = None


class AssistantRecommendation(BaseModel):
    text: str
    scenario_id: str | None = None


class AiAnswer(BaseModel):
    """Lo que esperamos del servicio de IA (se valida; si no calza, se usa el fallback)."""

    answer: str = Field(min_length=1)
    scenario_id: str | None = None
    recommendation: AssistantRecommendation | None = None
    affected_edges: list[str] = Field(default_factory=list)
    assumptions: list[str] = Field(default_factory=list)  # se ignora: la lista canónica la pone el backend
    # Zona en la que se respondió (la IA puede cambiar de zona). El backend verifica ambos contra la base.
    zone_id: str | None = None
    zone_status: Literal["READY", "BUILDING"] | None = None


class AssistantAnswer(AiAnswer):
    source: Literal["llm", "fallback"]
    cached: bool = False


# ---------- Zonas dinámicas y ciudad ----------


class ExploreRequest(BaseModel):
    center: list[float] = Field(min_length=2, max_length=2, description="[lon, lat]")
    side_m: int | None = Field(default=None, description="Lado de la zona en metros (800 a 2500; por defecto 1500)")
    name: str | None = Field(default=None, max_length=120)


class StreetMatch(BaseModel):
    name: str
    comuna: str
    center: list[float] = Field(min_length=2, max_length=2, description="[lon, lat]")
    edge_ids: list[str] = Field(description="Hasta 20 edges de la calle, los más cercanos al centro")
    lanes_max: int
    allows_bus_lane: bool
    zone_ids: list[str] = Field(description="Zonas READY con algún tramo de la calle, ordenadas por cuántos tramos contienen (la primera es la mejor)")


class CityInfo(BaseModel):
    available: bool
    bbox: list[float] | None = Field(default=None, description="[min_lon, min_lat, max_lon, max_lat]")
    comunas: list[str] = Field(default_factory=list)
    zones: int = Field(description="Zonas READY")
