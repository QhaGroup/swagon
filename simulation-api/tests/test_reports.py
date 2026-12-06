import pytest

from app.reports.data import aggregate_streets, _engine_labels
from app.reports.map_svg import render_map_svg
from app.schemas import EdgeImpact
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
    assert "Resumen automático" in html  # fuente determinista, no IA
    assert "Redactado por IA" not in html
    assert "Documento de trabajo · no oficial" in html  # sin APP_REPORT_ORGANIZATION
    assert "Municipalidad" not in html
    assert "motor de prueba" in html and "× SUMO" not in html and "SUMO, " not in html
    assert "Límite:" not in html  # la zona de prueba no define assumption_limits

    comp = client.get(f"{API}/scenarios/{scenario['id']}/comparison").json()
    warnings = (comp["trip_analysis"] or {}).get("warnings", [])
    if warnings:
        assert f"Advertencias ({len(warnings)})" in html
        assert warnings[0] in html.replace("&#39;", "'")
    else:
        assert "Advertencias (" not in html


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


def _edge(edge_id, name, delta, intervened=False):
    return EdgeImpact(
        edge_id=edge_id, name=name, effect="worsened" if delta > 0 else "improved",
        baseline_congestion=0.3, proposed_congestion=round(0.3 + delta, 2), delta_congestion=delta,
        baseline_speed_kmh=20, proposed_speed_kmh=15, delta_speed_kmh=-5, is_intervened=intervened,
    )  # fmt: skip


def test_aggregate_streets_one_row_per_street():
    edges = [_edge("a", "Los Leones", 0.08), _edge("b", "Lota", 0.2, True), _edge("c", "Los Leones", -0.12), _edge("d", "Los Leones", 0.05)]
    rows = aggregate_streets(edges)
    assert [r.name for r in rows] == ["Lota", "Los Leones"]  # por magnitud
    leones = rows[1]
    assert leones.n_edges == 3 and leones.effect == "improved" and leones.delta_congestion == -0.12  # tramo de mayor |delta|
    assert not leones.is_intervened and rows[0].is_intervened
    # intervenida si cualquiera de sus tramos lo es
    assert aggregate_streets([_edge("a", "X", 0.1), _edge("b", "X", 0.06, True)])[0].is_intervened


def test_report_html_aggregates_and_labels_trips(client):
    scenario = _ready(client)
    html = client.get(f"{API}/scenarios/{scenario['id']}/report", params={"format": "html"}).text
    comp = client.get(f"{API}/scenarios/{scenario['id']}/comparison").json()
    names = [e["name"] or e["edge_id"] for e in comp["edge_impacts"]]
    rows = html.split('class="data streets"')[1].split("</table>")[0].count("<tr")
    assert rows - 1 == len(set(names))  # menos la fila de encabezado
    if comp["trip_analysis"]:
        assert "Umbral de cambio" in html and "15" in html


def test_engine_labels_never_say_sumo_for_fake():
    assert _engine_labels("fake-v3", 3) == ("Motor de prueba", "Swagon 0.1.0 · motor de prueba")
    assert _engine_labels("sumo-abc123", 3)[0] == "3 × SUMO"
    assert _engine_labels(None, 3)[0] == "Motor de prueba"


def test_organization_and_assumption_limits(tmp_path):
    import json
    import shutil

    from fastapi.testclient import TestClient

    from app.config import Settings
    from app.main import create_app
    from tests.conftest import FIXTURE_ZONES

    zones = tmp_path / "zones"
    shutil.copytree(FIXTURE_ZONES, zones)
    zone_json = zones / "demo-centro" / "zone.json"
    meta = json.loads(zone_json.read_text())
    meta["assumption_limits"] = ["límite uno de prueba."]  # parcial: la segunda no tiene límite
    zone_json.write_text(json.dumps(meta))
    settings = Settings(
        database_url=f"sqlite:///{tmp_path}/t.db", fake_engine_delay_s=0, engine="fake", zones_dir=zones,
        report_organization="Organización de Prueba",
    )  # fmt: skip
    with TestClient(create_app(settings)) as c:
        html = c.get(f"{API}/scenarios/{_ready(c)['id']}/report", params={"format": "html"}).text
        assert "Organización de Prueba" in html and "Documento de trabajo" not in html
        assert html.count("Límite:") == 1 and "límite uno de prueba." in html
        # el contrato de la API no expone los límites
        assert "assumption_limits" not in c.get(f"{API}/zones").json()[0]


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
    assert svg.count("<polyline") == 5  # la intervenida son dos trazos (marino + blanco)
    assert 'stroke-dasharray="9 6"' in svg  # mejora = punteada
    assert "<circle" not in svg  # solo se marcan los semáforos intervenidos
    for color in ("#1f3a5f", "#b3261e", "#0f6f66", "#bcc2cb"):
        assert f'stroke="{color}"' in svg
    assert " m</text>" in svg  # barra de escala calculada
    assert "A&amp;B" in svg  # escapado
    assert "<svg" in render_map_svg({"features": []}, {}, set())
