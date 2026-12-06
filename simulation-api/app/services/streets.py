"""Índice de calles de la ciudad: carga de streets.jsonl y búsqueda por nombre (ver docs/santiago.md).

PostgreSQL: columna `geom` (punto PostGIS) con índice GiST y trigram sobre el nombre normalizado.
SQLite: búsqueda simple con LIKE.
"""

import hashlib
import json
import logging
import math
import unicodedata
from pathlib import Path

from sqlalchemy import Engine, text
from sqlmodel import Session, col, delete, select

from app.db import is_postgres
from app.models import MetaRow, StreetRow
from app.schemas import StreetMatch

log = logging.getLogger(__name__)

HASH_KEY = "streets_hash"
CHUNK = 5000
MAX_CANDIDATES = 5000
MAX_EDGE_IDS = 20


def normalize(value: str) -> str:
    """Minúsculas, sin tildes y con espacios colapsados: 'Avenida  Andrés Bello' -> 'avenida andres bello'."""
    nfkd = unicodedata.normalize("NFKD", value)
    return " ".join("".join(c for c in nfkd if not unicodedata.combining(c)).lower().split())


def _file_hash(path: Path) -> str:
    h = hashlib.sha1()
    with path.open("rb") as f:
        for block in iter(lambda: f.read(1 << 20), b""):
            h.update(block)
    return h.hexdigest()


def _rows(path: Path):
    with path.open(encoding="utf-8") as f:
        for n, line in enumerate(f, 1):
            line = line.strip()
            if not line:
                continue
            try:
                d = json.loads(line)
                lon, lat = d["center"]
                yield {
                    "edge_id": str(d["edge_id"]), "name": d["name"], "name_norm": normalize(d["name"]),
                    "comuna": d.get("comuna") or "", "comuna_norm": normalize(d.get("comuna") or ""),
                    "lanes": int(d.get("lanes") or 1), "speed_kmh": d.get("speed_kmh"), "highway": d.get("highway"),
                    "allows_bus_lane": bool(d.get("allows_bus_lane", False)), "lon": float(lon), "lat": float(lat),
                    "length_m": d.get("length_m"),
                }  # fmt: skip
            except (KeyError, ValueError, TypeError):
                log.warning("streets.jsonl línea %s inválida, se ignora", n)


def load_streets(db_engine: Engine, city_dir: Path) -> bool:
    """Carga streets.jsonl si cambió desde la última carga. Devuelve True si recargó."""
    path = Path(city_dir) / "streets.jsonl"
    if not path.exists():
        return False
    digest = _file_hash(path)
    with Session(db_engine) as session:
        meta = session.get(MetaRow, HASH_KEY)
        if meta is not None and meta.value == digest:
            return False
        # Todo en una transacción: las búsquedas ven el índice viejo hasta que la nueva carga se confirma.
        session.exec(delete(StreetRow))
        total, chunk = 0, []
        for row in _rows(path):
            chunk.append(row)
            if len(chunk) >= CHUNK:
                session.execute(StreetRow.__table__.insert(), chunk)
                total, chunk = total + len(chunk), []
        if chunk:
            session.execute(StreetRow.__table__.insert(), chunk)
            total += len(chunk)
        if is_postgres(db_engine):
            session.execute(text("UPDATE streets SET geom = ST_SetSRID(ST_MakePoint(lon, lat), 4326)"))
        if meta is None:
            meta = MetaRow(key=HASH_KEY, value=digest)
        meta.value = digest
        session.add(meta)
        session.commit()
    log.info("Índice de calles cargado: %s edges desde %s", total, path)
    return True


def has_streets(session: Session) -> bool:
    return session.exec(select(StreetRow.id).limit(1)).first() is not None


def comunas(session: Session) -> list[str]:
    return sorted(session.exec(select(StreetRow.comuna).distinct()).all(), key=normalize)


def _dist2(lon: float, lat: float, point: list[float]) -> float:
    k = math.cos(math.radians(point[1]))
    return ((lon - point[0]) * k) ** 2 + (lat - point[1]) ** 2


def _like_escape(value: str) -> str:
    return value.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


def _zones_for(edges, ready_bboxes, contains) -> list[str]:
    """Zonas con algún tramo de la calle, ordenadas por cuántos tramos contienen (la primera es la mejor).

    Una calle larga cruza zonas aunque su centro quede fuera; y una zona que solo roza la calle en el borde
    queda al final.
    """
    counts = [(sum(contains(bbox, [e.lon, e.lat]) for e in edges), zid) for zid, bbox in ready_bboxes]
    return [zid for n, zid in sorted(counts, key=lambda t: (-t[0], t[1])) if n > 0]


def search(
    session: Session,
    q: str,
    comuna: str | None,
    near: list[float] | None,
    limit: int,
    ready_bboxes: list[tuple[str, list[float]]],
) -> list[StreetMatch]:
    from app.geo import contains

    qn = normalize(q)
    query = select(StreetRow).where(col(StreetRow.name_norm).like(f"%{_like_escape(qn)}%", escape="\\"))
    if comuna:
        query = query.where(StreetRow.comuna_norm == normalize(comuna))
    if near is not None and is_postgres(session.get_bind()):
        query = query.order_by(
            text("geom <-> ST_SetSRID(ST_MakePoint(:lon, :lat), 4326)").bindparams(lon=near[0], lat=near[1])
        )
    rows = session.exec(query.limit(MAX_CANDIDATES)).all()

    groups: dict[tuple[str, str], list[StreetRow]] = {}
    for r in rows:
        groups.setdefault((r.name, r.comuna), []).append(r)

    out: list[tuple[tuple, StreetMatch]] = []
    for (name, comuna_name), edges in groups.items():
        mean = [sum(e.lon for e in edges) / len(edges), sum(e.lat for e in edges) / len(edges)]
        # Centro = el edge más cercano al punto de referencia (o al centroide): siempre cae sobre la calle.
        ref = near if near is not None else mean
        edges.sort(key=lambda e: _dist2(e.lon, e.lat, ref))
        c = edges[0]
        center = [c.lon, c.lat]
        name_norm = c.name_norm
        starts = name_norm.startswith(qn) or any(w.startswith(qn) for w in name_norm.split())
        match = StreetMatch(
            name=name, comuna=comuna_name, center=center, edge_ids=[e.edge_id for e in edges[:MAX_EDGE_IDS]],
            lanes_max=max(e.lanes for e in edges), allows_bus_lane=any(e.allows_bus_lane for e in edges),
            zone_ids=_zones_for(edges, ready_bboxes, contains),
        )  # fmt: skip
        out.append(((not starts, _dist2(c.lon, c.lat, near) if near else 0, -len(edges), name_norm), match))
    out.sort(key=lambda t: t[0])
    return [m for _, m in out[:limit]]
