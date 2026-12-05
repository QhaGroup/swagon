"""Catálogo de intervenciones soportadas (cerrado)."""

from app.schemas import InterventionType

CATALOG: list[InterventionType] = [
    InterventionType(
        type="SPEED_LIMIT",
        label="Cambiar velocidad máxima",
        description="Modifica la velocidad máxima de una o más calles.",
        target_kind="edge",
        complexity="low",
    ),
    InterventionType(
        type="LANE_CLOSURE",
        label="Cerrar pista",
        description="Cierra una pista de una calle al tránsito.",
        target_kind="edge",
        complexity="medium",
    ),
    InterventionType(
        type="BUS_LANE",
        label="Pista exclusiva bus",
        description="Convierte una pista en exclusiva para buses.",
        target_kind="edge",
        complexity="medium",
    ),
    InterventionType(
        type="TRAFFIC_LIGHT_TIMING",
        label="Cambiar ciclo de semáforo",
        description="Modifica la duración de las fases de un semáforo.",
        target_kind="traffic_light",
        complexity="low",
    ),
]

COMPLEXITY_BY_TYPE = {t.type.value: t.complexity for t in CATALOG}
