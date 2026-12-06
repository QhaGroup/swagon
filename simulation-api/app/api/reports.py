import re
import unicodedata
from typing import Literal

from fastapi import APIRouter, Query
from fastapi.responses import HTMLResponse, Response

from app.api.deps import SessionDep, SettingsDep, ZonesDep
from app.reports.data import build_report_data
from app.reports.render import render_html, render_pdf

router = APIRouter(tags=["scenarios"])


def _slug(name: str) -> str:
    ascii_ = unicodedata.normalize("NFKD", name).encode("ascii", "ignore").decode()
    return re.sub(r"[^a-z0-9]+", "-", ascii_.lower()).strip("-") or "escenario"


@router.get(
    "/scenarios/{scenario_id}/report",
    operation_id="getScenarioReport",
    response_class=Response,
    responses={200: {"content": {"application/pdf": {}, "text/html": {}}}},
)
def get_report(
    scenario_id: str,
    session: SessionDep,
    zones: ZonesDep,
    settings: SettingsDep,
    format: Literal["pdf", "html"] = Query(default="pdf"),
) -> Response:
    data = build_report_data(session, zones, scenario_id, settings)
    html = render_html(data)
    if format == "html":
        return HTMLResponse(html)
    pdf = render_pdf(html)
    filename = f"swagon-{_slug(data.scenario_name)}.pdf"
    return Response(pdf, media_type="application/pdf", headers={"Content-Disposition": f'attachment; filename="{filename}"'})
