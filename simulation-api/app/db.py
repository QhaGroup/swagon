from collections.abc import Iterator
from pathlib import Path

from fastapi import Request
from sqlalchemy import Engine, inspect, text
from sqlmodel import Session, SQLModel, create_engine


def make_engine(database_url: str) -> Engine:
    connect_args = {}
    if database_url.startswith("sqlite:///"):
        connect_args["check_same_thread"] = False
        db_path = database_url.removeprefix("sqlite:///")
        if db_path != ":memory:":
            Path(db_path).parent.mkdir(parents=True, exist_ok=True)
    return create_engine(database_url, connect_args=connect_args)


# Columnas agregadas después de la primera versión: (tabla, columna, DDL). Sin Alembic: ALTER TABLE simple.
_ADDED_COLUMNS = [
    ("scenarios", "is_preset", "BOOLEAN NOT NULL DEFAULT 0"),
    ("simulation_runs", "fingerprint", "VARCHAR"),
    ("simulation_runs", "trips", "JSON"),
    ("simulation_runs", "replicate_metrics", "JSON"),
]


def init_db(engine: Engine) -> None:
    from app import models  # noqa: F401  registra las tablas

    SQLModel.metadata.create_all(engine)
    inspector = inspect(engine)
    for table, column, ddl in _ADDED_COLUMNS:
        if table in inspector.get_table_names() and column not in {c["name"] for c in inspector.get_columns(table)}:
            with engine.begin() as conn:
                conn.execute(text(f"ALTER TABLE {table} ADD COLUMN {column} {ddl}"))


def get_session(request: Request) -> Iterator[Session]:
    with Session(request.app.state.db_engine) as session:
        yield session
