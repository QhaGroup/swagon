"""Calibra la demanda de autos de una zona con los flujos vehiculares de SECTRA (routeSampler de SUMO).

    uv run python scripts/calibrate_zone.py --id providencia-oriente [--scale 0.4] [--duration 3600]

Fuente: capa ArcGIS "Flujo Vehicular en el Área Metropolitana de Santiago" (fuente original SECTRA,
publicada por el Observatorio de Ciudades UC, licencia CC BY-NC 4.0). Campos usados:
- nombre      nombre de la vía (nomenclatura antigua: p.ej. "11 DE SEPTIEMBRE" = Av. Nueva Providencia)
- transito    0 = doble sentido, 1 = sentido de digitalización de la línea, -1 = sentido contrario
- flujo_v_h   flujo estimado veh/h. Ojo: son valores discretos ≈ múltiplos de 1111 (≈ pistas × 1111),
              es decir una estimación por capacidad/categoría de la vía, NO conteos observados.

Pasos:
  1. Descarga (y cachea) los tramos SECTRA dentro del bbox -> sim-data/zones/<id>/sectra_flows.geojson
  2. Empareja cada tramo con edges SUMO cercanos de nombre y sentido compatibles
  3. Escribe conteos objetivo por edge para el periodo simulado -> sectra_counts.xml
  4. Genera rutas candidatas (randomTrips) y corre routeSampler -> cars.rou.xml calibrado
     (el anterior queda en cars.random.rou.xml; la red NO se regenera)
  5. Si buses.rou.xml cubre menos que el periodo, repite su patrón (misma frecuencia y recorridos)
     hasta cubrirlo: demanda estacionaria de punta, igual que los autos
"""

import argparse
import json
import shutil
import sys
import xml.etree.ElementTree as ET
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
sys.path.insert(0, str(ROOT))

from app.engine.sumo_tools import sumo_available  # noqa: E402
from app.zonebuild.sectra import DEFAULT_SCALE, fetch_sectra, match_edges, route_sample, write_counts  # noqa: E402


def extend_buses(buses: Path, duration: int) -> int:
    """Repite el patrón de buses (desplazado en el tiempo) hasta cubrir `duration`. Devuelve cuántos agregó."""
    tree = ET.parse(buses)
    root = tree.getroot()
    original = [v for v in root.iter("vehicle") if "_rep" not in v.get("id")]
    if not original:
        return 0
    period = max(float(v.get("depart")) for v in original)
    period = (period // 60 + 1) * 60  # p. ej. último bus en 840 s => patrón de 900 s
    for v in [v for v in root.iter("vehicle") if "_rep" in v.get("id")]:
        root.remove(v)
    added, k = 0, 1
    while k * period < duration:
        for v in original:
            depart = float(v.get("depart")) + k * period
            if depart >= duration:
                continue
            clone = ET.fromstring(ET.tostring(v))
            clone.set("id", f"{v.get('id')}_rep{k}")
            clone.set("depart", f"{depart:.2f}")
            root.append(clone)
            added += 1
        k += 1
    ET.indent(tree)
    tree.write(buses, encoding="utf-8", xml_declaration=True)
    return added


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    parser.add_argument("--id", required=True)
    parser.add_argument("--duration", type=int, default=3600, help="debe cubrir calentamiento + medición + margen (APP_SIM_*)")
    parser.add_argument("--scale", type=float, default=0.4, help="factor sobre flujos SECTRA. 0.4 = la demanda más alta que la red sostiene sin una fila que crece sin fin (0.45 ya la acumula; ver docs/faq.md §4)")
    parser.add_argument("--candidates-per-hour", type=int, default=30000, help="rutas candidatas para routeSampler")
    parser.add_argument("--seed", type=int, default=42)
    parser.add_argument("--refresh", action="store_true", help="volver a descargar SECTRA")
    args = parser.parse_args()

    if not sumo_available():
        raise SystemExit("SUMO no está instalado. Ejecuta: uv sync --extra sumo")
    import sumolib

    zone = json.loads((ROOT / "app" / "data" / "zones" / args.id / "zone.json").read_text())
    sim_dir = ROOT / "sim-data" / "zones" / args.id
    cfg = ET.parse(sim_dir / "osm.sumocfg").getroot()
    net_path = sim_dir / cfg.find("input/net-file").get("value")
    net = sumolib.net.readNet(str(net_path))

    print("1/4 Flujos SECTRA...")
    sectra = fetch_sectra(zone["bbox"], sim_dir / "sectra_flows.geojson", args.refresh)
    print(f"  {len(sectra['features'])} tramos SECTRA en el bbox")

    print("2/4 Emparejando con la red SUMO...")
    assigned, stats = match_edges(net, sectra)
    if not assigned:
        raise SystemExit("Ningún tramo SECTRA calzó con la red: se mantiene la demanda actual.")
    print(f"  tramos emparejados: {stats['matched']}/{stats['features']} -> {len(assigned)} edges con conteo")
    if stats["unmatched_names"]:
        top = sorted(stats["unmatched_names"].items(), key=lambda kv: -kv[1])[:8]
        print("  sin emparejar:", ", ".join(f"{n} ({c})" for n, c in top))

    print("3/4 Conteos objetivo...")
    counts = sim_dir / "sectra_counts.xml"
    write_counts(assigned, counts, args.duration, args.scale)
    total_target = sum(int(e.get("entered")) for e in ET.parse(counts).getroot().iter("edge"))
    print(f"  {len(assigned)} edges, suma de conteos objetivo = {total_target} (periodo {args.duration}s, scale {args.scale})")

    print("4/4 Rutas candidatas + routeSampler...")
    cars = sim_dir / "cars.rou.xml"
    backup = sim_dir / "cars.random.rou.xml"
    if not backup.exists():
        shutil.copy(cars, backup)
    log = route_sample(net_path, counts, sim_dir, cars, args.duration, args.candidates_per_hour, args.seed)
    summary = [ln for ln in log.splitlines() if any(k in ln for k in ("GEH", "Wrote", "deficit", "Sampled", "count"))]
    print("  " + "\n  ".join(summary[-8:]))
    buses = sim_dir / "buses.rou.xml"
    if buses.exists():
        print(f"  buses: +{extend_buses(buses, args.duration)} repeticiones del patrón hasta {args.duration}s")
    n = sum(1 for _ in ET.parse(cars).getroot().iter("vehicle"))
    print(f"\n✅ {n} autos calibrados en {cars.relative_to(ROOT)} (anterior en {backup.name}).")
    print("   Revertir: cp sim-data/zones/<id>/cars.random.rou.xml sim-data/zones/<id>/cars.rou.xml")


if __name__ == "__main__":
    main()
