from functools import lru_cache
from pathlib import Path
from typing import Literal

from pydantic import field_validator
from pydantic_settings import BaseSettings, SettingsConfigDict

APP_DIR = Path(__file__).parent
API_VERSION = "0.1.0"


class Settings(BaseSettings):
    """Configuración vía variables de entorno con prefijo APP_ (o archivo .env)."""

    model_config = SettingsConfigDict(env_prefix="APP_", env_file=".env", extra="ignore")

    # "auto": SUMO en zonas con red generada (sim-data) y fake en el resto (o si SUMO no está instalado).
    # "fake": siempre resultados plausibles sin SUMO. "sumo": siempre SUMO (falla si no hay red).
    engine: Literal["auto", "fake", "sumo"] = "auto"
    database_url: str = "sqlite:///./data/app.db"
    # Una carpeta por zona con zone.json, map.json y traffic_lights.json (scripts/build_zone.py).
    zones_dir: Path = APP_DIR / "data" / "zones"
    # Una carpeta por zona con la red/demanda SUMO: sim-data/zones/<zone_id>/osm.sumocfg
    sumo_root: Path = Path("./sim-data/zones")
    # Ventana de simulación SUMO: calentamiento (no se mide, la red parte vacía) + medición + margen para que
    # los viajes medidos terminen. La demanda de la zona debe cubrir las tres (calibrate_zone.py --duration).
    sim_warmup_s: int = 900
    sim_duration_s: int = 1800  # ventana de medición
    sim_cooldown_s: int = 900
    sim_timeout_s: float = 600
    # Semillas por simulación SUMO. Se promedian y dan el intervalo de confianza (t de Student, pareado por
    # semilla). Valor elegido con scripts/measure_noise.py: ver docs/faq.md §5.
    sim_replications: int = 12
    keep_sim_outputs: bool = False  # True para depurar outputs XML de SUMO
    fake_engine_delay_s: float = 3.0
    # Cola de trabajos (runs y construcción de zonas). embedded: hilos de worker dentro de la API;
    # external: la API solo encola y `python -m app.worker` los ejecuta (requiere PostgreSQL); off: nadie ejecuta.
    worker_mode: Literal["embedded", "external", "off"] = "embedded"
    worker_slots: int = 2  # trabajos simultáneos (cada run usa sim_replications procesos SUMO)
    job_poll_s: float = 0.5
    job_heartbeat_s: float = 15
    # Un trabajo RUNNING sin latido por más de esto lo tiene un worker muerto (modo external).
    job_stale_s: float = 90
    # Zonas exploradas: <data_dir>/zones/<zone_id>/ (zone.json, map.json, red y rutas SUMO juntos).
    data_dir: Path = Path("./data")
    # Red y datos de la ciudad (scripts/build_city.py): city.net.xml.gz, city.json, streets.jsonl.
    city_dir: Path = Path("./sim-data/city")
    cors_origins: list[str] = ["*"]
    run_baseline_on_startup: bool = True
    # Servicio de IA (César): POST {ai_service_url}/ask. Sin URL, el asistente responde con el fallback determinista.
    ai_service_url: str | None = None
    ai_timeout_s: float = 20
    # Organización que se muestra en el encabezado del informe (APP_REPORT_ORGANIZATION). Sin valor, el
    # informe se rotula "Documento de trabajo · no oficial" para que no pase por un documento institucional.
    report_organization: str | None = None

    @field_validator("report_organization", mode="before")
    @classmethod
    def _blank_org_is_none(cls, v):
        if isinstance(v, str):
            v = v.strip()
        return v or None

    @field_validator("ai_service_url", mode="before")
    @classmethod
    def _empty_url_is_none(cls, v):
        # docker-compose pasa APP_AI_SERVICE_URL="" cuando no hay IA configurada
        if isinstance(v, str):
            v = v.strip().rstrip("/")
        return v or None


@lru_cache
def get_settings() -> Settings:
    return Settings()
