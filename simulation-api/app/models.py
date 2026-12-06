"""Tablas (SQLModel). Intervenciones y métricas se guardan como JSON (JSONB en PostgreSQL)."""

from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from sqlalchemy import JSON, Column
from sqlalchemy.dialects.postgresql import JSONB
from sqlmodel import Field, SQLModel

# JSONB en PostgreSQL, JSON en SQLite.
JSONType = JSON().with_variant(JSONB(), "postgresql")


def new_id(prefix: str) -> str:
    return f"{prefix}_{uuid4().hex[:8]}"


def utcnow() -> datetime:
    return datetime.now(UTC)


class ScenarioRow(SQLModel, table=True):
    __tablename__ = "scenarios"

    id: str = Field(primary_key=True)
    zone_id: str = Field(index=True)
    name: str
    description: str | None = None
    is_baseline: bool = False
    is_preset: bool = False
    baseline_scenario_id: str | None = None
    interventions: list[dict[str, Any]] = Field(default_factory=list, sa_column=Column(JSONType, nullable=False))
    created_at: datetime = Field(default_factory=utcnow)


class RunRow(SQLModel, table=True):
    __tablename__ = "simulation_runs"

    id: str = Field(primary_key=True)
    scenario_id: str = Field(foreign_key="scenarios.id", index=True)
    status: str = Field(index=True)
    fingerprint: str | None = Field(default=None, index=True)
    progress: float = 0.0
    created_at: datetime = Field(default_factory=utcnow, index=True)
    started_at: datetime | None = None
    finished_at: datetime | None = None
    error: dict[str, Any] | None = Field(default=None, sa_column=Column(JSONType))
    metrics: list[dict[str, Any]] | None = Field(default=None, sa_column=Column(JSONType))
    edge_metrics: list[dict[str, Any]] | None = Field(default=None, sa_column=Column(JSONType))
    # {semilla: {veh_id: [duración_s, "c"|"b", calle_origen]}}; None en runs antiguos
    trips: dict[str, dict[str, list]] | None = Field(default=None, sa_column=Column(JSONType))
    # {"window": {warmup_s, measure_s, cooldown_s} | None, "seeds": {semilla: {métrica: valor}}}: base de los
    # intervalos de confianza. None en runs antiguos.
    replicate_metrics: dict[str, Any] | None = Field(default=None, sa_column=Column(JSONType))


class AssistantAnswerRow(SQLModel, table=True):
    """Caché de respuestas de la IA (solo source=llm)."""

    __tablename__ = "assistant_answers"

    key: str = Field(primary_key=True)
    answer: dict[str, Any] = Field(sa_column=Column(JSONType, nullable=False))
    created_at: datetime = Field(default_factory=utcnow)


class ZoneRow(SQLModel, table=True):
    """Estado de cada zona (prioritarias y exploradas). Los archivos de la zona viven en disco."""

    __tablename__ = "zones"

    id: str = Field(primary_key=True)
    name: str
    kind: str = "explored"  # curated | explored
    status: str = Field(default="BUILDING", index=True)  # BUILDING | READY | FAILED
    bbox: list[float] = Field(sa_column=Column(JSONType, nullable=False))
    center: list[float] = Field(sa_column=Column(JSONType, nullable=False))
    area_km2: float | None = None
    progress: float = 0.0
    stage: str | None = None
    error: dict[str, Any] | None = Field(default=None, sa_column=Column(JSONType))
    created_at: datetime = Field(default_factory=utcnow, index=True)
    started_at: datetime | None = None
    finished_at: datetime | None = None


class JobRow(SQLModel, table=True):
    """Cola de trabajos: un run PENDING (kind=run, ref_id=run id) o una construcción de zona (kind=zone_build)."""

    __tablename__ = "jobs"

    id: str = Field(primary_key=True)
    kind: str
    ref_id: str = Field(index=True)
    status: str = Field(default="QUEUED", index=True)  # QUEUED | RUNNING | DONE | FAILED
    # Mayor = antes. Lo que pide una persona (runs de la API, zonas exploradas) pasa delante de los escenarios
    # precargados que se simulan al arrancar.
    priority: int = Field(default=0)
    created_at: datetime = Field(default_factory=utcnow, index=True)
    locked_at: datetime | None = None  # latido: el worker lo renueva mientras vive
    locked_by: str | None = None
    finished_at: datetime | None = None
    error: dict[str, Any] | None = Field(default=None, sa_column=Column(JSONType))


class StreetRow(SQLModel, table=True):
    """Índice de calles de la ciudad (una fila por edge de streets.jsonl)."""

    __tablename__ = "streets"

    id: int | None = Field(default=None, primary_key=True)
    edge_id: str
    name: str
    name_norm: str = Field(index=True)  # minúsculas y sin tildes
    comuna: str
    comuna_norm: str = Field(index=True)
    lanes: int = 1
    speed_kmh: float | None = None
    highway: str | None = None
    allows_bus_lane: bool = False
    lon: float
    lat: float
    length_m: float | None = None
    # PostgreSQL agrega además `geom geometry(Point, 4326)` (ver db.init_db).


class MetaRow(SQLModel, table=True):
    """Clave/valor simple (hash del streets.jsonl cargado)."""

    __tablename__ = "meta"

    key: str = Field(primary_key=True)
    value: str
