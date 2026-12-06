import pytest

from app.reports.map_svg import render_map_svg
from tests.test_api import API, BASELINE, LANE_CLOSURE, create, start_and_wait


def _ready(client) -> dict:
    scenario = create(client, LANE_CLOSURE)
    start_and_wait(client, BASELINE)
    start_and_wait(client, scenario["id"])
    return scenario


def test_html_report(client):
    scenario = _ready(client)
    res = client.get(f"{API}/scenarios/{scenario['id']}/report", params={"format": "html"})
    assert res.status_code == 200
    assert res.headers["content-type"].startswith("text/html")
    html = res.text
    assert "Cierre pista Alameda" in html
    assert "Impact Score" in html
    assert "Demanda sintética de prueba." in html  # supuestos de la zona
    assert "<svg" in html
    assert "Qué NO dice este informe" in html
    assert "Resumen automático" in html

    comp = client.get(f"{API}/scenarios/{scenario['id']}/comparison").json()
    warnings = (comp["trip_analysis"] or {}).get("warnings", [])
    if warnings:
        assert "Advertencias sobre los promedios" in html
        assert warnings[0] in html.replace("&#39;", "'")
    else:
        assert "Advertencias sobre los promedios" not in html


def test_report_errors(client):
    assert client.get(f"{API}/scenarios/nope/report").status_code == 404

    scenario = create(client, LANE_CLOSURE)
    res = client.get(f"{API}/scenarios/{scenario['id']}/report", params={"format": "html"})
    assert res.status_code == 409
    assert res.json()["error"]["code"] == "RUN_NOT_DONE"

    start_and_wait(client, BASELINE)
    assert client.get(f"{API}/scenarios/{BASELINE}/report", params={"format": "html"}).status_code == 422
    assert client.get(f"{API}/scenarios/{scenario['id']}/report", params={"format": "docx"}).status_code == 422


def test_pdf_report(client):
    scenario = _ready(client)
    res = client.get(f"{API}/scenarios/{scenario['id']}/report")  # pdf por defecto
    if res.status_code == 501:
        assert res.json()["error"]["code"] == "PDF_UNAVAILABLE"
        pytest.skip("WeasyPrint sin librerías nativas en esta máquina")
    assert res.status_code == 200
    assert res.headers["content-type"] == "application/pdf"
    assert res.content.startswith(b"%PDF")
    assert res.headers["content-disposition"] == 'attachment; filename="swagon-cierre-pista-alameda.pdf"'


def test_map_svg_styles_edges_by_effect():
    def edge(id_, coords):
        return {"geometry": {"type": "LineString", "coordinates": coords}, "properties": {"kind": "edge", "id": id_, "name": "A&B"}}

    geo = {
        "features": [
            edge("a", [[-70.65, -33.44], [-70.64, -33.44]]),
            edge("b", [[-70.65, -33.44], [-70.65, -33.43]]),
            edge("c", [[-70.64, -33.44], [-70.64, -33.43]]),
            edge("d", [[-70.65, -33.43], [-70.64, -33.43]]),
            {"geometry": {"type": "Point", "coordinates": [-70.645, -33.435]}, "properties": {"kind": "traffic_light", "id": "t"}},
        ]
    }
    svg = render_map_svg(geo, {"b": "worsened", "c": "improved"}, {"a"})
    assert svg.startswith("<svg") and svg.endswith("</svg>")
    assert svg.count("<polyline") == 4
    assert svg.count("<circle") == 1
    for color in ("#1b2430", "#d64545", "#0f9d8a", "#c9ccd1"):
        assert f'stroke="{color}"' in svg
    assert "A&amp;B" in svg  # escapado
    assert "<svg" in render_map_svg({"features": []}, {}, set())
