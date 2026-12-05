"""Catálogo único de métricas: label, unidad y qué dirección es mejora."""

from typing import Literal

from app.schemas import Metric

METRIC_DEFS: dict[str, tuple[str, str, Literal["lower", "higher"]]] = {
    "avg_travel_time": ("Tiempo de viaje promedio", "s", "lower"),
    "avg_waiting_time": ("Tiempo de espera promedio", "s", "lower"),
    "avg_queue_length": ("Largo de cola promedio", "m", "lower"),
    "throughput": ("Vehículos que completan viaje", "veh", "higher"),
    "co2_total": ("Emisiones CO₂", "kg", "lower"),
}


def build_metric(key: str, value: float) -> Metric:
    label, unit, better = METRIC_DEFS[key]
    return Metric(key=key, label=label, unit=unit, value=round(value, 1), better=better)
