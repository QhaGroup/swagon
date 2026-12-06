"""Zonas dinámicas: registro en la base, exploración (POST /zones/explore) y construcción en el worker.

La zona nace BUILDING con un trabajo `zone_build` en la cola. Al terminar la construcción pasa a READY (no espera
al baseline) y se encola su baseline `baseline-<id>` como un run normal; hasta que termine, comparar escenarios
de esa zona responde RUN_NOT_DONE como en cualquier zona recién creada.
"""

import json
import logging
import shutil
import threading
import time
from pathlib import Path
from uuid import uuid4

from sqlalchemy import Engine
from sqlmodel import Session, col, select

from app import zonebuild
from app.config import Settings
from app.errors import ApiError, not_found
from app.geo import bbox_area_km2, bbox_around, contains, margin_m
from app.models import JobRow, StreetRow, ZoneRow, utcnow
from app.schemas import ZoneBuild, ZoneBuildFailure, ZoneInfo
from app.services.jobs import KIND_RUN, KIND_ZONE_BUILD, JobQueue
from app.services.runs import RunService
from app.services.scenarios import as_utc, ensure_baselines, ensure_presets
from app.zone import Zone, ZoneRegistry, baseline_id, bbox_polygon

log = logging.getLogger(__name__)

DEDUPE_MARGIN_M = 300
PROGRESS_COMMIT_EVERY_S = 1.0


def city_not_available() -> ApiError:
    return ApiError(503, "CITY_NOT_AVAILABLE", "La red de la ciudad no está construida en este servidor")


class ZoneService:
    def __init__(
        self, db_engine: Engine, zones: ZoneRegistry, settings: Settings, jobs: JobQueue, runs: RunService
    ):
        self.db_engine = db_engine
        self.zones = zones
        self.settings = settings
        self.jobs = jobs
        self.runs = runs
        self._explore_lock = threading.Lock()

    # ---------- Registro de zonas prioritarias ----------

    def sync_curated(self) -> None:
        """Registra en la base las zonas de `zones_dir` (idempotente)."""
        with Session(self.db_engine) as session:
            for zone in self.zones.zones.values():
                if zone.meta.get("kind", "curated") != "curated" or session.get(ZoneRow, zone.id) is not None:
                    continue
                bbox = zone.meta["bbox"]
                session.add(
                    ZoneRow(
                        id=zone.id, name=zone.meta["name"], kind="curated", status="READY", bbox=bbox,
                        center=zone.meta["center"], area_km2=bbox_area_km2(bbox), progress=1.0,
                        finished_at=utcnow(),
                    )  # fmt: skip
                )
            session.commit()

    def rebuild_outdated(self) -> list[str]:
        """Reencola las zonas exploradas cuya demanda no cubre la ventana actual del motor.

        Una zona construida con una ventana más corta (p. ej. 900 s antes de pasar a 1 h) deja la medición sin
        autos y sus runs fallan. Sin red ciudad no se puede reconstruir: se deja como está.
        """
        if not zonebuild.city_available(Path(self.settings.city_dir)) or self.zones.data_dir is None:
            return []
        window = self.settings.sim_warmup_s + self.settings.sim_duration_s + self.settings.sim_cooldown_s
        rebuilt = []
        with Session(self.db_engine) as session:
            rows = session.exec(select(ZoneRow).where(ZoneRow.kind == "explored", ZoneRow.status == "READY")).all()
            for row in rows:
                meta_path = self.zones.explored_dir(row.id) / "zone.json"
                try:
                    built_for = json.loads(meta_path.read_text()).get("demand_window_s") or 0
                except (OSError, ValueError):
                    built_for = 0
                if built_for >= window:
                    continue
                self.zones.unregister(row.id)
                row.status, row.progress, row.stage, row.error = "BUILDING", 0.0, "En cola (demanda desactualizada)", None
                row.started_at = row.finished_at = None
                session.add(row)
                self.jobs.enqueue(session, KIND_ZONE_BUILD, row.id)
                rebuilt.append(row.id)
                log.info("Zona %s: demanda de %s s < ventana de %s s, se reconstruye", row.id, built_for, window)
            session.commit()
        return rebuilt

    # ---------- Lectura ----------

    def info(self, session: Session, zone_id: str) -> ZoneInfo:
        row = session.get(ZoneRow, zone_id)
        if row is None:
            raise not_found("Zone", zone_id)
        return self._info(row)

    def list_zones(self, session: Session, include_all: bool) -> list[ZoneInfo]:
        query = select(ZoneRow)
        if not include_all:
            query = query.where(ZoneRow.status == "READY")
        rows = session.exec(query).all()
        rows.sort(key=lambda r: (r.kind != "curated", r.id if r.kind == "curated" else r.created_at.isoformat()))
        self.zones.refresh()
        return [self._info(r) for r in rows if include_all or r.id in self.zones.zones]

    def ready_count(self, session: Session) -> int:
        return len(session.exec(select(ZoneRow.id).where(ZoneRow.status == "READY")).all())

    def ready_bboxes(self, session: Session) -> list[tuple[str, list[float]]]:
        return [(r.id, r.bbox) for r in session.exec(select(ZoneRow).where(ZoneRow.status == "READY")).all()]

    def status_of(self, session: Session, zone_id: str) -> str | None:
        row = session.get(ZoneRow, zone_id)
        return row.status if row else None

    def _info(self, row: ZoneRow) -> ZoneInfo:
        zone = self.zones.zones.get(row.id) if row.status == "READY" else None
        if zone is not None:
            base = zone.info()
        else:  # BUILDING / FAILED, o READY construida por otro proceso que este aún no carga
            base = ZoneInfo(
                id=row.id, name=row.name, demand_profile="En construcción", bbox=row.bbox, center=row.center,
                baseline_scenario_id=baseline_id(row.id), polygon=bbox_polygon(row.bbox),
            )  # fmt: skip
        build = None
        if row.kind == "explored":
            build = ZoneBuild(
                progress=row.progress, stage=row.stage,
                error=ZoneBuildFailure.model_validate(row.error) if row.error else None,
                started_at=as_utc(row.started_at), finished_at=as_utc(row.finished_at),
            )  # fmt: skip
        return base.model_copy(
            update={"name": row.name, "kind": row.kind, "status": row.status, "area_km2": row.area_km2, "build": build}
        )

    # ---------- Exploración ----------

    def explore(self, session: Session, center: list[float], side_m: int | None, name: str | None) -> tuple[ZoneInfo, bool]:
        """Devuelve (zona, creada). Si una zona READY/BUILDING ya contiene el punto con margen, la reutiliza."""
        side = side_m if side_m is not None else zonebuild.EXPLORE_DEFAULT_SIDE_M
        if not zonebuild.EXPLORE_MIN_SIDE_M <= side <= zonebuild.EXPLORE_MAX_SIDE_M:
            raise ApiError(
                422, "VALIDATION_ERROR", "Invalid request",
                [{"field": "side_m",
                  "message": f"Debe estar entre {zonebuild.EXPLORE_MIN_SIDE_M} y {zonebuild.EXPLORE_MAX_SIDE_M} m"}],
            )  # fmt: skip
        lon, lat = center
        if not (-180 <= lon <= 180 and -90 <= lat <= 90):
            raise ApiError(422, "VALIDATION_ERROR", "Invalid request", [{"field": "center", "message": "[lon, lat] fuera de rango"}])
        if not zonebuild.city_available(self.settings.city_dir):
            raise city_not_available()
        city_bbox = self.city_bbox()
        if city_bbox is not None and not contains(city_bbox, center):
            raise ApiError(422, "OUTSIDE_CITY", "El punto está fuera de Santiago urbano")

        with self._explore_lock:
            rows = session.exec(select(ZoneRow).where(col(ZoneRow.status).in_(["READY", "BUILDING"]))).all()
            best = max(rows, key=lambda r: margin_m(r.bbox, center), default=None)
            if best is not None and margin_m(best.bbox, center) >= DEDUPE_MARGIN_M:
                return self._info(best), False
            bbox = bbox_around(center, side)
            row = ZoneRow(
                id=f"zona-{uuid4().hex[:8]}", name=(name or "").strip() or self._default_name(session, center),
                kind="explored", status="BUILDING", bbox=bbox, center=[round(lon, 6), round(lat, 6)],
                area_km2=bbox_area_km2(bbox), stage="En cola",
            )  # fmt: skip
            session.add(row)
            self.jobs.enqueue(session, KIND_ZONE_BUILD, row.id)
            session.commit()
            session.refresh(row)
        self.jobs.notify()
        return self._info(row), True

    def city_bbox(self) -> list[float] | None:
        try:
            bbox = json.loads((Path(self.settings.city_dir) / "city.json").read_text()).get("bbox")
            return [float(x) for x in bbox] if bbox and len(bbox) == 4 else None
        except (OSError, ValueError):
            return None

    def _default_name(self, session: Session, center: list[float]) -> str:
        """«<calle principal> · <comuna>»: la calle con más pistas cerca del centro."""
        lon, lat = center
        d = 0.003  # ~300 m
        rows = session.exec(
            select(StreetRow).where(
                StreetRow.lon > lon - d, StreetRow.lon < lon + d, StreetRow.lat > lat - d, StreetRow.lat < lat + d
            )
        ).all()
        if rows:
            main = max(rows, key=lambda r: (r.lanes, -((r.lon - lon) ** 2 + (r.lat - lat) ** 2)))
            return f"{main.name} · {main.comuna}"
        return f"Zona {lat:.4f}, {lon:.4f}"

    # ---------- Construcción (la llama un worker) ----------

    def build(self, zone_id: str) -> None:
        with Session(self.db_engine) as session:
            row = session.get(ZoneRow, zone_id)
            if row is None or row.status != "BUILDING":
                return
            row.started_at, row.stage, row.progress = utcnow(), "Iniciando", 0.0
            session.add(row)
            session.commit()
            spec = zonebuild.ZoneBuildSpec(zone_id=row.id, name=row.name, bbox=tuple(row.bbox), kind="explored")

            last = [0.0]

            def on_progress(p: float, stage: str) -> None:
                if time.monotonic() - last[0] < PROGRESS_COMMIT_EVERY_S:
                    return
                last[0] = time.monotonic()
                row.progress, row.stage = round(min(max(p, 0.0), 0.99), 2), stage
                session.add(row)
                session.commit()

            out_dir = self.zones.explored_dir(zone_id)
            try:
                if out_dir.exists():
                    shutil.rmtree(out_dir)  # restos de un intento anterior
                out_dir.parent.mkdir(parents=True, exist_ok=True)
                result = zonebuild.build_zone(spec, Path(self.settings.city_dir), out_dir, on_progress)
                zone = Zone(out_dir)
            except zonebuild.ZoneBuildError as exc:
                log.warning("Zona %s: construcción falló (%s): %s", zone_id, exc.code, exc.message)
                self._fail(session, row, out_dir, exc.code, exc.message)
                return
            except Exception:
                log.exception("Zona %s: error inesperado al construir", zone_id)
                self._fail(session, row, out_dir, "BUILD_FAILED", "Error inesperado al construir la zona")
                return

            row.status, row.progress, row.stage, row.error, row.finished_at = "READY", 1.0, "Lista", None, utcnow()
            row.area_km2 = result.area_km2 or row.area_km2
            session.add(row)
            session.commit()
            self.zones.register(zone)
            log.info("Zona %s lista (%s edges, %s km2)", zone_id, result.edges, result.area_km2)

            ensure_baselines(session, self.zones)
            preset_ids = ensure_presets(session, self.zones)
            for scenario_id in [zone.baseline_scenario_id, *[p for p in preset_ids if p.startswith(f"preset-{zone.id}-")]]:
                self.runs.start_run(session, scenario_id)

    def _fail(self, session: Session, row: ZoneRow, out_dir: Path, code: str, message: str) -> None:
        shutil.rmtree(out_dir, ignore_errors=True)
        row.status, row.error, row.stage, row.finished_at = "FAILED", {"code": code, "message": message}, "Falló", utcnow()
        session.add(row)
        session.commit()

    # ---------- Recuperación ----------

    def fail_interrupted(self, jobs: list[JobRow]) -> None:
        """Trabajos colgados (reinicio o worker muerto): sus runs y zonas no van a terminar."""
        run_ids = [j.ref_id for j in jobs if j.kind == KIND_RUN]
        if run_ids:
            self.runs.fail_interrupted(run_ids)
        with Session(self.db_engine) as session:
            for job in jobs:
                row = session.get(ZoneRow, job.ref_id) if job.kind == KIND_ZONE_BUILD else None
                if row is not None and row.status == "BUILDING":
                    self._fail(session, row, self.zones.explored_dir(row.id), "BUILD_FAILED", "Construcción interrumpida por un reinicio")
