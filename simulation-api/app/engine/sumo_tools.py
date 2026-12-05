"""Localiza la instalación de SUMO (paquete pip eclipse-sumo) sin configuración manual."""

import os
import shutil
import sys
from functools import lru_cache
from pathlib import Path


@lru_cache
def sumo_home() -> Path | None:
    try:
        import sumo  # paquete eclipse-sumo
    except ImportError:
        env = os.environ.get("SUMO_HOME")
        return Path(env) if env else None
    os.environ.setdefault("SUMO_HOME", sumo.SUMO_HOME)
    return Path(sumo.SUMO_HOME)


def sumo_available() -> bool:
    if sumo_home() is None:
        return False
    try:
        import sumolib  # noqa: F401
        import traci  # noqa: F401
    except ImportError:
        return False
    return binary("sumo") is not None


def binary(name: str) -> str | None:
    home = sumo_home()
    if home and (home / "bin" / name).exists():
        return str(home / "bin" / name)
    return shutil.which(name)


def tool(name: str) -> list[str]:
    """Comando para ejecutar un script de $SUMO_HOME/tools con el Python actual."""
    home = sumo_home()
    if home is None:
        raise RuntimeError("SUMO no está instalado: uv sync --extra sumo")
    return [sys.executable, str(home / "tools" / name)]
