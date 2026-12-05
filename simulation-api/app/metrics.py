"""Catálogo único de métricas: label, unidad y qué dirección es mejora."""

from typing import Literal

from app.schemas import Metric

METRIC_DEFS: dict[str, tuple[str, str, Literal["lower", "higher"]]] = {
    "avg_travel_time": ("Tiempo de viaje promedio", "s", "lower"),
    "avg_waiting_time": ("Demora promedio (tiempo detenido)", "s", "lower"),
    "avg_speed": ("Velocidad promedio", "km/h", "higher"),
    "avg_queue_length": ("Largo de fila promedio", "m", "lower"),
    "max_queue_length": ("Largo de fila máximo", "m", "lower"),
    "throughput": ("Vehículos que completan viaje", "veh", "higher"),
    "pending_trips": ("Viajes pendientes al final", "veh", "lower"),
    "co2_total": ("Emisiones CO₂", "kg", "lower"),
}

# Peso de cada métrica en el Impact Score (suman 1).
IMPACT_WEIGHTS: dict[str, float] = {
    "avg_travel_time": 0.25,
    "avg_waiting_time": 0.20,
    "max_queue_length": 0.15,
    "throughput": 0.15,
    "pending_trips": 0.10,
    "co2_total": 0.15,
}

COUNT_METRICS = {"throughput", "pending_trips"}


def build_metric(key: str, value: float) -> Metric:
    label, unit, better = METRIC_DEFS[key]
    value = round(value) if key in COUNT_METRICS else round(value, 1)
    return Metric(key=key, label=label, unit=unit, value=value, better=better)
