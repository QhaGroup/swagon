#!/usr/bin/env bash
# Genera la red, el mapa y la demanda de una zona a partir de OpenStreetMap.
# Se corre DENTRO del contenedor de herramientas (no necesitas SUMO en tu PC):
#
#   docker compose run --rm tools scripts/build-zone.sh <zona> "<oeste,sur,este,norte>"
#   ej: docker compose run --rm tools scripts/build-zone.sh providencia "-70.6114,-33.4244,-70.6006,-33.4154"
#
# Variables opcionales:
#   SKIP_DOWNLOAD=1   reutiliza el .osm.xml.gz ya descargado (red reproducible aunque OSM cambie)
#   TRIP_PERIOD=1.2   segundos entre viajes generados (menor = más autos). 1.2 ≈ 3.000 autos/hora
#   TRIP_END=4500     segundos de demanda (debe cubrir calentamiento + duración: 900 + 3600)
#   OVERPASS_URL=...  servidor de OpenStreetMap (por defecto el principal; los públicos a veces se saturan)
#   URBAN_SPEED_KMH=50  velocidad para calles urbanas SIN límite en OSM (límite urbano en Chile).
#                       Sin esto, SUMO asume 100 km/h en avenidas "primary". Las que tienen maxspeed lo conservan.
set -euo pipefail

ZONE="${1:?Falta el nombre de la zona}"
BBOX="${2:?Falta el bbox: oeste,sur,este,norte}"
TRIP_PERIOD="${TRIP_PERIOD:-1.2}"
TRIP_END="${TRIP_END:-4500}"
OVERPASS_URL="${OVERPASS_URL:-https://overpass-api.de/api/interpreter}"
URBAN_SPEED_KMH="${URBAN_SPEED_KMH:-50}"
DIR="sumo/zones/${ZONE}"
TOOLS="${SUMO_HOME}/tools"

mkdir -p "$DIR/osm" "$DIR/networks" "$DIR/demand"
cd "$DIR"

echo "▶ SUMO $(sumo --version | head -1)"

# 1) Mapa de OpenStreetMap
if [[ "${SKIP_DOWNLOAD:-0}" != "1" ]]; then
  echo "▶ Descargando OpenStreetMap ($BBOX)"
  python3 "$TOOLS/osmGet.py" --bbox="$BBOX" --prefix "osm/${ZONE}" \
    --url "$OVERPASS_URL" --retries 5 --retry-delay 10 --timeout 120
  gzip -f "osm/${ZONE}_bbox.osm.xml"
fi

# 2) Tipos de calle: los de SUMO para OSM, con velocidad urbana chilena en calles sin límite marcado
python3 - "$TOOLS/../data/typemap/osmNetconvert.typ.xml" "osm/typemap.typ.xml" "$URBAN_SPEED_KMH" <<'PY'
import sys, xml.etree.ElementTree as ET
src, dst, kmh = sys.argv[1], sys.argv[2], float(sys.argv[3])
urban = {f"highway.{t}" for t in ["trunk", "trunk_link", "primary", "primary_link", "secondary", "secondary_link",
                                   "tertiary", "tertiary_link", "unclassified", "residential"]}
tree = ET.parse(src)
for t in tree.getroot().iter("type"):
    if t.get("id") in urban:
        t.set("speed", f"{kmh / 3.6:.2f}")
tree.write(dst)
PY

# 3) Red de SUMO
#   --output.street-names        guarda los nombres de las calles (los usa find_street)
#   --keep-edges.by-vclass       solo calles para autos y buses
#   --keep-edges.components 1    descarta pedazos de red desconectados (evita viajes imposibles)
#   --tls.guess-signals/join     semáforos de OSM agrupados por cruce
echo "▶ Convirtiendo a red de SUMO"
netconvert --osm-files "osm/${ZONE}_bbox.osm.xml.gz" -o networks/base.net.xml.gz \
  --type-files osm/typemap.typ.xml \
  --geometry.remove --junctions.join --roundabouts.guess --ramps.guess \
  --tls.guess-signals --tls.join --tls.discard-simple \
  --keep-edges.by-vclass passenger,bus --remove-edges.isolated --keep-edges.components 1 \
  --output.street-names true --output.original-names true \
  --lefthand false --no-warnings true

# 4) Mapa para el frontend (mismos IDs que la red)
echo "▶ Exportando GeoJSON"
python3 "$TOOLS/net/net2geojson.py" -n networks/base.net.xml.gz -o networks/base.geojson

# 5) Demanda sintética: viajes que entran y salen por el borde de la zona
echo "▶ Generando demanda (un viaje cada ${TRIP_PERIOD} s durante ${TRIP_END} s)"
python3 "$TOOLS/randomTrips.py" -n networks/base.net.xml.gz -o demand/raw.trips.xml \
  -b 0 -e "$TRIP_END" -p "$TRIP_PERIOD" --fringe-factor max --min-distance 300 \
  --vehicle-class passenger --trip-attributes 'departLane="best" departSpeed="max"' \
  --seed 42

# Deja solo los viajes que tienen alguna ruta posible (quedan como trips: SUMO elige la ruta al simular)
echo "▶ Filtrando viajes imposibles"
duarouter -n networks/base.net.xml.gz --route-files demand/raw.trips.xml -o demand/demand.rou.xml \
  --ignore-errors --write-trips true --no-step-log --no-warnings
echo "   $(grep -c '<trip ' demand/raw.trips.xml) viajes generados → $(grep -c '<trip ' demand/demand.rou.xml) válidos"

rm -f demand/*.alt.xml demand/raw.trips.xml

echo "✅ Zona ${ZONE} lista en ${DIR}"
ls -la networks demand osm
