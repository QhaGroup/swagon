"""Tablas (SQLModel). Intervenciones y métricas se guardan como JSON: 2 tablas en total."""

from datetime import UTC, datetime
from typing import Any
from uuid import uuid4

from sqlalchemy import JSON, Column
from sqlmodel import Field, SQLModel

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
    interventions: list[dict[str, Any]] = Field(default_factory=list, sa_column=Column(JSON, nullable=False))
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
    error: dict[str, Any] | None = Field(default=None, sa_column=Column(JSON))
    metrics: list[dict[str, Any]] | None = Field(default=None, sa_column=Column(JSON))
    edge_metrics: list[dict[str, Any]] | None = Field(default=None, sa_column=Column(JSON))
    # {semilla: {veh_id: [duración_s, "c"|"b", calle_origen]}}; None en runs antiguos
    trips: dict[str, dict[str, list]] | None = Field(default=None, sa_column=Column(JSON))
    # {"window": {warmup_s, measure_s, cooldown_s} | None, "seeds": {semilla: {métrica: valor}}}: base de los
    # intervalos de confianza. None en runs antiguos.
    replicate_metrics: dict[str, Any] | None = Field(default=None, sa_column=Column(JSON))


class AssistantAnswerRow(SQLModel, table=True):
    """Caché de respuestas de la IA (solo source=llm)."""

    __tablename__ = "assistant_answers"

    key: str = Field(primary_key=True)
    answer: dict[str, Any] = Field(sa_column=Column(JSON, nullable=False))
    created_at: datetime = Field(default_factory=utcnow)
