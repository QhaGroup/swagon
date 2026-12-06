# Polígono de la zona Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** `GET /zones` y `GET /zones/{id}/map` devuelven `polygon` (GeoJSON Polygon) = área exacta simulada.

**Architecture:** `Zone` lee `polygon` de `zone.json` o lo deriva del `bbox`; `ZoneInfo` y el bloque `zone` del mapa lo exponen. Contrato 0.7.0 aditivo.

**Tech Stack:** FastAPI, Pydantic, pytest, OpenAPI 3.1.

**Spec:** `docs/superpowers/specs/2026-12-06-poligono-zona-design.md`

## Global Constraints
- Aditivo: `bbox` y todo lo existente se mantiene.
- Polígono: `{"type": "Polygon", "coordinates": [[[lon, lat], ...]]}`, anillo cerrado (primer punto = último), sentido antihorario.
- Repo público, sin servicios pagados. FAQ se actualiza en el mismo PR.

## Review Focus
- `zone.json` sin `polygon` (zonas viejas, fixtures) → se deriva del bbox, no rompe. Test en Task 1.
- `polygon` explícito en `zone.json` → se devuelve tal cual, no se pisa con el bbox. Test en Task 1.
- La respuesta real valida contra el contrato (test_contract). Task 1.
- `/map` y `/zones` devuelven el mismo polígono. Test en Task 1.
- El informe y el asistente siguen sin incluir campos internos (`assumption_limits`). Ya cubierto por tests existentes.

---

### Task 1: polygon en backend + contrato

**Files:**
- Modify: `simulation-api/app/schemas.py` (`ZoneInfo`), `simulation-api/app/zone.py`, `contracts/simulation-api.yaml`
- Modify: `simulation-api/app/data/zones/providencia-oriente/zone.json` (polígono explícito = bbox)
- Modify: `simulation-api/scripts/build_zone.py:250` (escribe `polygon`)
- Test: `simulation-api/tests/test_api.py`

**Interfaces:**
- Produces: `bbox_polygon(bbox: list[float]) -> dict` en `app/zone.py`; `ZoneInfo.polygon: dict`; `map_response()["zone"]["polygon"]`.

- [ ] Test `test_zone_polygon_defaults_to_bbox`: para cada zona de `/zones`, `polygon["type"] == "Polygon"`, anillo de 5 puntos, `ring[0] == ring[-1]`, esquinas = bbox; `/map` devuelve el mismo polígono.
- [ ] Test `test_zone_polygon_explicit_is_kept`: copiar fixtures a tmp, poner un polígono triangular en `demo-centro/zone.json`, `/zones` lo devuelve igual.
- [ ] Correr: falla (no existe `polygon`).
- [ ] Implementar: `ZoneInfo.polygon: dict` (requerido, descripción del spec); `Zone.info()` usa `meta.get("polygon") or bbox_polygon(bbox)`; `map_response` lo incluye.
- [ ] Contrato 0.7.0: changelog, `ZoneInfo.polygon` (requerido) y `MapResponse.zone.polygon` (requerido), esquema `GeoJsonPolygon`, ejemplos.
- [ ] `build_zone.py` escribe `"polygon": bbox_polygon(bbox)` (import desde `app.zone`, como ya hace el script si aplica; si no, función local idéntica).
- [ ] `pytest -q`: todo pasa.
- [ ] Commit.

### Task 2: FAQ y tipos del front

**Files:**
- Modify: `docs/faq.md` (fila en tabla de estado + pregunta "¿Qué es el polígono de la zona?")
- Modify: `frontend/src/api/schema.d.ts` regenerado desde el contrato si hay script (`npm run` en frontend), si no, se deja al front.

- [ ] Editar FAQ.
- [ ] Regenerar tipos si existe script; correr `npm test` del front si se regeneró.
- [ ] Commit.
