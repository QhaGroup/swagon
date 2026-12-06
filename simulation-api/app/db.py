from collections.abc import Iterator
from pathlib import Path

from fastapi import Request
from sqlalchemy import Engine, inspect, text
from sqlmodel import Session, SQLModel, create_engine


def normalize_url(database_url: str) -> str:
    """Acepta postgres:// y postgresql:// (formato de Railway) y fija el driver psycopg 3."""
    for prefix in ("postgres://", "postgresql://"):
        if database_url.startswith(prefix):
            return "postgresql+psycopg://" + database_url.removeprefix(prefix)
    return database_url


def is_postgres(engine: Engine) -> bool:
    return engine.dialect.name == "postgresql"


def make_engine(database_url: str) -> Engine:
    database_url = normalize_url(database_url)
    connect_args = {}
    kwargs = {}
    if database_url.startswith("sqlite:///"):
        connect_args["check_same_thread"] = False
        db_path = database_url.removeprefix("sqlite:///")
        if db_path != ":memory:":
            Path(db_path).parent.mkdir(parents=True, exist_ok=True)
    else:
        connect_args["options"] = "-c timezone=utc"  # los datetime naive de la app son UTC
        kwargs["pool_pre_ping"] = True
    return create_engine(database_url, connect_args=connect_args, **kwargs)


# Columnas agregadas después de la primera versión: (tabla, columna, DDL). Sin Alembic: ALTER TABLE simple.
_ADDED_COLUMNS = [
    ("scenarios", "is_preset", "BOOLEAN NOT NULL DEFAULT false"),
    ("simulation_runs", "fingerprint", "VARCHAR"),
    ("simulation_runs", "trips", "JSON"),
    ("simulation_runs", "replicate_metrics", "JSON"),
    ("jobs", "priority", "INTEGER NOT NULL DEFAULT 0"),
]

# Solo PostgreSQL: geometría del punto de cada calle e índices de búsqueda (trigram sobre el nombre sin tildes).
_PG_STREETS_DDL = [
    "ALTER TABLE streets ADD COLUMN IF NOT EXISTS geom geometry(Point, 4326)",
    "CREATE INDEX IF NOT EXISTS ix_streets_geom ON streets USING gist (geom)",
    "CREATE INDEX IF NOT EXISTS ix_streets_name_trgm ON streets USING gin (name_norm gin_trgm_ops)",
]


def init_db(engine: Engine) -> None:
    from app import models  # noqa: F401  registra las tablas

    if is_postgres(engine):
        with engine.begin() as conn:
            # Un advisory lock evita carreras si la API y el worker arrancan a la vez sobre una base vacía.
            conn.execute(text("SELECT pg_advisory_xact_lock(7340211)"))
            conn.execute(text("CREATE EXTENSION IF NOT EXISTS postgis"))
            conn.execute(text("CREATE EXTENSION IF NOT EXISTS pg_trgm"))
            SQLModel.metadata.create_all(conn)
            _add_columns(conn)
            for ddl in _PG_STREETS_DDL:
                conn.execute(text(ddl))
        return
    SQLModel.metadata.create_all(engine)
    with engine.begin() as conn:
        _add_columns(conn)


def _add_columns(conn) -> None:
    inspector = inspect(conn)
    tables = set(inspector.get_table_names())
    for table, column, ddl in _ADDED_COLUMNS:
        if table in tables and column not in {c["name"] for c in inspector.get_columns(table)}:
            conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}"))


def get_session(request: Request) -> Iterator[Session]:
    with Session(request.app.state.db_engine) as session:
        yield session
