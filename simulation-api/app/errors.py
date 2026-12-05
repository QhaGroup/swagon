"""Formato único de error: {"error": {"code", "message", "details"}}."""

from typing import Any

from fastapi import FastAPI, Request
from fastapi.exceptions import RequestValidationError
from fastapi.responses import JSONResponse


class ApiError(Exception):
    def __init__(
        self,
        status_code: int,
        code: str,
        message: str,
        details: list[dict[str, Any]] | None = None,
    ):
        super().__init__(message)
        self.status_code = status_code
        self.code = code
        self.message = message
        self.details = details


def not_found(kind: str, id_: str) -> ApiError:
    return ApiError(404, "NOT_FOUND", f"{kind} {id_} not found")


def validation_error(message: str, details: list[dict[str, Any]]) -> ApiError:
    return ApiError(422, "VALIDATION_ERROR", message, details)


def _body(code: str, message: str, details: list[dict[str, Any]] | None = None) -> dict:
    error: dict[str, Any] = {"code": code, "message": message}
    if details:
        error["details"] = details
    return {"error": error}


def _format_loc(loc: tuple) -> str:
    parts: list[str] = []
    for item in loc:
        if item == "body":
            continue
        if isinstance(item, int):
            parts.append(f"[{item}]")
        elif item in {"SPEED_LIMIT", "LANE_CLOSURE", "BUS_LANE", "TRAFFIC_LIGHT_TIMING"}:
            continue  # tag del discriminador, no aporta al cliente
        else:
            parts.append(("." if parts else "") + str(item))
    return "".join(parts)


def register_error_handlers(app: FastAPI) -> None:
    @app.exception_handler(ApiError)
    async def _api_error(_: Request, exc: ApiError) -> JSONResponse:
        return JSONResponse(status_code=exc.status_code, content=_body(exc.code, exc.message, exc.details))

    @app.exception_handler(RequestValidationError)
    async def _validation(_: Request, exc: RequestValidationError) -> JSONResponse:
        details = [{"field": _format_loc(tuple(e["loc"])), "message": e["msg"]} for e in exc.errors()]
        return JSONResponse(status_code=422, content=_body("VALIDATION_ERROR", "Invalid request", details))

    @app.exception_handler(Exception)
    async def _unhandled(_: Request, exc: Exception) -> JSONResponse:
        return JSONResponse(status_code=500, content=_body("INTERNAL_ERROR", "Unexpected error"))
