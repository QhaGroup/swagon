"""Construcción de zonas recortadas de la red de Santiago urbano (ver docs/santiago.md).

Contrato entre el pipeline de datos (implementación) y el backend (el worker la llama).
La implementación real vive en `app/zonebuild/builder.py`; este módulo fija la interfaz.
"""

from collections.abc import Callable
from dataclasses import dataclass, field
from pathlib import Path
from typing import Literal

EXPLORE_DEFAULT_SIDE_M = 1500
EXPLORE_MIN_SIDE_M = 800
# Según docs/santiago.md §Benchmarks: hasta 1.500 m una réplica de 3.600 s tarda < 45 s; a 2.000 m ya son ~200 s y se
# acumulan teleports; 2.500 m queda fuera.
EXPLORE_MAX_SIDE_M = 2000

ZoneBuildCode = Literal["OUTSIDE_CITY", "NO_ROADS", "CALIBRATION_FAILED", "BUILD_FAILED"]
BuildProgress = Callable[[float, str], None]  # (0..1, etapa legible: "Recortando red", "Calibrando demanda", ...)


@dataclass(frozen=True)
class ZoneBuildSpec:
    zone_id: str
    name: str
    bbox: tuple[float, float, float, float]  # (min_lon, min_lat, max_lon, max_lat)
    kind: Literal["curated", "explored"] = "explored"


@dataclass
class ZoneBuildResult:
    zone_dir: Path
    edges: int
    traffic_lights: int
    area_km2: float
    stats: dict = field(default_factory=dict)  # tiempos por etapa, autos calibrados, etc.


class ZoneBuildError(Exception):
    def __init__(self, code: ZoneBuildCode, message: str):
        super().__init__(message)
        self.code = code
        self.message = message


def city_available(city_dir: Path) -> bool:
    return (Path(city_dir) / "city.net.xml.gz").exists() and (Path(city_dir) / "city.json").exists()


def build_zone(spec: ZoneBuildSpec, city_dir: Path, out_dir: Path, on_progress: BuildProgress) -> ZoneBuildResult:
    """Recorta la red ciudad al bbox, calibra la demanda con SECTRA y escribe la zona completa en `out_dir`.

    Escritura atómica (temporal + rename). No corre el baseline. Lanza ZoneBuildError.
    """
    from app.zonebuild.builder import build_zone as _impl  # implementación del pipeline de datos

    return _impl(spec, Path(city_dir), Path(out_dir), on_progress)
