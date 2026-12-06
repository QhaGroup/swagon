"""Evita que el código y contracts/simulation-api.yaml se desalineen."""

from pathlib import Path

import yaml

CONTRACT = Path(__file__).parents[2] / "contracts" / "simulation-api.yaml"
METHODS = {"get", "post", "put", "patch", "delete"}


def _operations(paths: dict, prefix: str = "") -> set[tuple[str, str]]:
    return {(m.upper(), prefix + p) for p, ops in paths.items() for m in ops if m in METHODS}


def test_contract_paths_match_implementation(client):
    contract = yaml.safe_load(CONTRACT.read_text())
    expected = _operations(contract["paths"], prefix="/api/v1")
    implemented = {op for op in _operations(client.app.openapi()["paths"]) if op[1].startswith("/api/v1")}
    assert expected - implemented == set(), "en el contrato pero no implementado"
    assert implemented - expected == set(), "implementado pero no está en el contrato"


def test_contract_schemas_cover_response_fields(client):
    contract = yaml.safe_load(CONTRACT.read_text())["components"]["schemas"]
    app_schemas = client.app.openapi()["components"]["schemas"]
    for name in ["Scenario", "Run", "Comparison", "ComparisonMethod", "TripAnalysis", "TripGroup", "ComparisonMetric", "EdgeImpact", "ImpactScore", "ZoneInfo", "TrafficLight", "AssistantQuestion", "AssistantAnswer", "AssistantRecommendation", "ZoneBuild", "ZoneBuildFailure", "ExploreRequest", "StreetMatch", "CityInfo"]:
        missing = set(app_schemas[name]["properties"]) - set(contract[name]["properties"])
        assert not missing, f"{name}: campos {missing} no están en el contrato"
