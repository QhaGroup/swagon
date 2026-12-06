from fastapi import APIRouter

from app.api.deps import SessionDep, SettingsDep, ZonesDep
from app.schemas import AssistantAnswer, AssistantQuestion
from app.services import assistant as service

router = APIRouter()


# `def` (no async) a propósito: corre en el threadpool de FastAPI. El servicio de IA vuelve a llamar a
# esta API (comparison, map) mientras esperamos; con una ruta async bloquearíamos el event loop (deadlock).
@router.post("/assistant/ask", tags=["assistant"], operation_id="askAssistant")
def ask_assistant(
    body: AssistantQuestion, session: SessionDep, zones: ZonesDep, settings: SettingsDep
) -> AssistantAnswer:
    return service.ask(session, zones, settings, body)
