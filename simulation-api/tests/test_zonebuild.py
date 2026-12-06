"""Constructor de zonas: unidades rápidas (sin red ciudad) + integración (se salta sin red ciudad o sin SUMO)."""

import json
from pathlib import Path

import pytest

from app.engine.sumo_tools import sumo_available
from app.zonebuild import ZoneBuildError, ZoneBuildSpec, build_zone, city_available
from app.zonebuild.builder import (
    bbox_around,
    bbox_inside,
    bbox_side_m,
    center_of,
    default_zone_name,
    main_street_and_comuna,
    zone_meta,
)
from app.zonebuild.netio import PolygonIndex, clean_name, point_along
from app.zonebuild.sectra import filter_bbox, names_match, norm, strip_header

CITY_DIR = Path(__file__).resolve().parents[1] / "sim-data" / "city"
SCRATCH = lambda *a, **k: None  # noqa: E731


def mini_city(tmp_path: Path) -> Path:
    city = tmp_path / "city"
    city.mkdir()
    (city / "city.json").write_text(json.dumps({"version": 1, "bbox": [-70.85, -33.65, -70.45, -33.30]}))
    (city / "city.net.xml.gz").write_bytes(b"")
    streets = [
        {"edge_id": "a", "name": "Avenida Providencia", "comuna": "Providencia", "lanes": 3, "speed_kmh": 50,
         "highway": "primary", "allows_bus_lane": True, "center": [-70.6100, -33.4300], "length_m": 80},
        {"edge_id": "b", "name": "Calle Menor", "comuna": "Providencia", "lanes": 1, "speed_kmh": 30,
         "highway": "residential", "allows_bus_lane": False, "center": [-70.6101, -33.4301], "length_m": 50},
        {"edge_id": "c", "name": "Avenida Lejana", "comuna": "Ñuñoa", "lanes": 4, "speed_kmh": 60,
         "highway": "primary", "allows_bus_lane": True, "center": [-70.5000, -33.4000], "length_m": 90},
    ]  # fmt: skip
    (city / "streets.jsonl").write_text("\n".join(json.dumps(s) for s in streets) + "\n")
    return city


# ---------- geometría ----------


def test_bbox_around_has_requested_side():
    w, h = bbox_side_m(bbox_around((-70.61, -33.43), 1500))
    assert w == pytest.approx(1500, abs=2) and h == pytest.approx(1500, abs=2)
    cx, cy = center_of(bbox_around((-70.61, -33.43), 1500))
    assert (cx, cy) == pytest.approx((-70.61, -33.43), abs=1e-5)


def test_bbox_inside():
    outer = (-70.85, -33.65, -70.45, -33.30)
    assert bbox_inside(bbox_around((-70.6, -33.4), 1000), outer)
    assert not bbox_inside(bbox_around((-70.46, -33.4), 5000), outer)


def test_point_along_midpoint():
    assert point_along([(0, 0), (10, 0), (10, 10)]) == pytest.approx((10, 0))
    assert point_along([(0, 0), (4, 0)], 0.25) == pytest.approx((1, 0))


def test_polygon_index_with_hole_and_overlap():
    big = {"type": "Feature", "properties": {"name": "Grande"},
           "geometry": {"type": "Polygon", "coordinates": [[[0, 0], [10, 0], [10, 10], [0, 10], [0, 0]],
                                                            [[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]]}}  # fmt: skip
    small = {"type": "Feature", "properties": {"name": "Chica"},
             "geometry": {"type": "MultiPolygon", "coordinates": [[[[4, 4], [6, 4], [6, 6], [4, 6], [4, 4]]]]}}  # fmt: skip
    import numpy as np

    idx = PolygonIndex([big, small])
    got = idx.assign(np.array([1.0, 5.0, 20.0]), np.array([1.0, 5.0, 20.0]))
    assert got == ["Grande", "Chica", None]


# ---------- nombres y SECTRA ----------


def test_clean_name_undoes_double_escape():
    assert clean_name("Avenida O&apos;Higgins") == "Avenida O'Higgins"
    assert clean_name(None) is None


def test_norm_and_names_match():
    assert norm("AV. Providencia") == "providencia"
    assert norm("11 DE SEPTIEMBRE") == "nueva providencia"  # alias de nomenclatura antigua
    assert names_match("costanera norte", "costanera norte tunel")
    assert not names_match("lota", "los leones")


def test_filter_bbox_keeps_only_intersecting():
    def f(x):
        return {"geometry": {"type": "LineString", "coordinates": [[x, 0.0], [x + 0.001, 0.0]]}, "properties": {}}

    out = filter_bbox({"features": [f(0.0), f(5.0)]}, (-0.01, -0.01, 0.01, 0.01))
    assert len(out["features"]) == 1


def test_strip_header_removes_machine_paths(tmp_path):
    p = tmp_path / "r.rou.xml"
    p.write_text('<?xml version="1.0"?>\n\n<!-- generated /Users/x/y -->\n\n<routes>\n</routes>\n')
    strip_header(p)
    assert "/Users" not in p.read_text() and "<routes>" in p.read_text()


# ---------- nombre y metadatos ----------


def test_default_name_is_main_street_and_comuna(tmp_path):
    city = mini_city(tmp_path)
    bbox = bbox_around((-70.6100, -33.4300), 800)
    assert main_street_and_comuna(city, bbox) == ("Avenida Providencia", "Providencia")
    assert default_zone_name(city, bbox, "") == "Avenida Providencia · Providencia"
    assert default_zone_name(city, bbox, "Zona") == "Avenida Providencia · Providencia"
    assert default_zone_name(city, bbox, "Mi cruce") == "Mi cruce"


def test_zone_meta_keeps_keys_and_names_the_place():
    spec = ZoneBuildSpec("z", "Z", (-70.62, -33.44, -70.60, -33.42))
    meta = zone_meta(spec, "Z", "Providencia", 2.0, 5000)
    assert set(meta) == {"id", "name", "description", "demand_profile", "bbox", "center", "assumptions", "assumption_limits",
                         "demand_window_s"}
    assert len(meta["assumptions"]) == len(meta["assumption_limits"])
    assert "Providencia" in meta["description"] and "2,0 km²" in meta["description"]
    assert any("SECTRA" in a for a in meta["assumptions"]) and any("OpenStreetMap" in a for a in meta["assumptions"])


# ---------- errores ----------


def test_city_available(tmp_path):
    assert not city_available(tmp_path)
    assert city_available(mini_city(tmp_path))


def test_outside_city(tmp_path):
    city = mini_city(tmp_path)
    spec = ZoneBuildSpec("lejos", "Lejos", bbox_around((-71.5, -33.0), 1500))
    with pytest.raises(ZoneBuildError) as exc:
        build_zone(spec, city, tmp_path / "out", SCRATCH)
    assert exc.value.code == "OUTSIDE_CITY"
    assert not (tmp_path / "out").exists()


def test_missing_city_is_build_failed(tmp_path):
    with pytest.raises(ZoneBuildError) as exc:
        build_zone(ZoneBuildSpec("z", "Z", bbox_around((-70.6, -33.4), 1500)), tmp_path / "nada", tmp_path / "o", SCRATCH)
    assert exc.value.code == "BUILD_FAILED"


# ---------- integración (red ciudad real) ----------


@pytest.mark.skipif(not (city_available(CITY_DIR) and sumo_available()), reason="sin sim-data/city o sin SUMO")
def test_build_zone_end_to_end(tmp_path):
    progress = []
    spec = ZoneBuildSpec("it", "", bbox_around((-70.6100, -33.4300), 1000))  # Providencia
    res = build_zone(spec, CITY_DIR, tmp_path / "zones" / "it", lambda p, s: progress.append((p, s)))
    zdir = tmp_path / "zones" / "it"
    assert res.zone_dir == zdir and res.edges > 50 and res.traffic_lights > 0
    for f in ("zone.json", "map.json", "traffic_lights.json", "osm.sumocfg", "net.net.xml.gz", "cars.rou.xml"):
        assert (zdir / f).exists(), f
    assert [p for p, _ in progress] == sorted(p for p, _ in progress) and progress[-1][0] == 1.0
    meta = json.loads((zdir / "zone.json").read_text())
    assert " · " in meta["name"] and meta["id"] == "it"
    assert not [p for p in zdir.parent.iterdir() if p.name != "it"], "no deben quedar temporales"
    from app.zone import Zone

    assert Zone(zdir).edges  # el registro de zonas la carga


def test_zone_meta_declares_synthetic_demand():
    from app.zonebuild import ZoneBuildSpec
    from app.zonebuild.builder import zone_meta

    spec = ZoneBuildSpec("z", "Z", (-70.60, -33.55, -70.58, -33.54))
    synth = zone_meta(spec, "Z", "La Florida", 2.25, 2500, synthetic=True)
    assert "SINTÉTICA" in synth["assumptions"][1] and "sintética" in synth["demand_profile"]
    assert len(synth["assumptions"]) == len(synth["assumption_limits"])
    assert "SECTRA" in zone_meta(spec, "Z", "Ñuñoa", 2.25, 2500)["assumptions"][1]
