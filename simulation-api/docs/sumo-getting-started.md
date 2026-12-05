# SUMO: guía rápida para la hackathon

Objetivo: en **~2 horas** pasar de no saber nada de SUMO a tener un script que corre un baseline y un escenario con una intervención, y muestra que las métricas cambian.

> **⚡ Atajo: todo lo de abajo ya está automatizado.** Si solo quieres una zona funcionando:
>
> ```bash
> cd simulation-api
> uv sync --extra sumo
> uv run python scripts/build_zone.py --id mi-zona --name "Mi zona" --bbox=<oeste,sur,este,norte>
> uv run python scripts/try_zone.py mi-zona
> ```
>
> Esta guía sirve para **entender qué pasa por dentro** y para depurar o calibrar una zona.

---

## 0. Conceptos mínimos (5 min de lectura)

SUMO es un simulador **microscópico**: simula cada vehículo individualmente, segundo a segundo.

| Concepto | Qué es | Archivo típico |
|---|---|---|
| **Network** | El grafo vial: `edges` (tramos de calle), `lanes` (pistas), `junctions` (intersecciones), semáforos (`tlLogic`) | `osm.net.xml.gz` |
| **Edge** | Un tramo dirigido de calle entre dos junctions. Una calle de doble sentido son 2 edges (uno con id que empieza con `-`) | — |
| **Lane** | Pista de un edge. Id = `{edge_id}_{index}`. **Index 0 = pista derecha** | — |
| **TLS** | Traffic Light System. Un semáforo con su programa de fases | dentro de la red |
| **Demand** | Los viajes: quién sale, de dónde, a dónde y cuándo | `*.trips.xml` / `*.rou.xml` |
| **Config** | Archivo que une red + demanda + opciones | `osm.sumocfg` |
| **Outputs** | XMLs con resultados | `tripinfo.xml`, `summary.xml`, … |
| **TraCI** | API para controlar la simulación desde Python mientras corre | — |
| **libsumo** | Misma API que TraCI pero en proceso (sin sockets): mucho más rápido | — |

Herramientas que vamos a usar:
- `sumo`: simulador sin interfaz (lo que usará el backend).
- `sumo-gui`: simulador con interfaz (para mirar y depurar).
- `netconvert`: convierte OSM → red SUMO.
- `netedit`: editor visual de redes (sirve para buscar ids de edges y semáforos).
- `osmWebWizard.py`: wizard web que hace todo el pipeline OSM → simulación en un clic.

---

## 1. Instalación (10 min)

### Opción recomendada: el extra `sumo` del proyecto

```bash
cd simulation-api
uv sync --extra sumo     # instala eclipse-sumo, libsumo, sumolib, traci y pyproj en .venv
source .venv/bin/activate
```

El backend y los scripts encuentran SUMO solos (no necesitan `SUMO_HOME`). Si quieres usar las tools a mano en la terminal:

```bash
export SUMO_HOME="$(python -c 'import sumo; print(sumo.SUMO_HOME)')"
echo $SUMO_HOME
ls $SUMO_HOME/tools | head      # debe listar scripts .py
```

Agrega el `export` a tu `~/.zshrc` o ejecútalo en cada terminal.

Verificar:

```bash
sumo --version
netconvert --version
python -c "import traci, sumolib, libsumo; print('ok')"
```

### Interfaz gráfica en macOS (opcional)

`sumo-gui` y `netedit` pueden necesitar **XQuartz** (`brew install --cask xquartz`, luego cerrar sesión y volver a entrar).
Si no funcionan, no te bloquees: con el wizard web y la salida por consola basta. Alternativa con Homebrew:

```bash
brew tap dlr-ts/sumo
brew install sumo
```

---

## 2. Tu primera simulación con osmWebWizard (20 min)

```bash
python $SUMO_HOME/tools/osmWebWizard.py
```

Se abre el navegador:

1. Navega a la zona de la demo y haz zoom.
2. Marca **"Select Area"** y dibuja un rectángulo. **Mantén la zona pequeña: ~1 km²** (unas 8x8 cuadras). Más grande = simulación lenta + más errores en la red.
3. En la pestaña de vehículos deja **Car** y **Bus** activos (desactiva peatones, bicicletas, trenes, etc. para simplificar).
   - "Through Traffic Factor" y "Count" controlan cuánta demanda se genera. Empieza con los valores por defecto.
4. Presiona **Generate Scenario**.

El wizard crea una carpeta (normalmente en `~/Sumo/<fecha-hora>/`) con:

```
osm.net.xml.gz           # red
osm.passenger.trips.xml  # demanda autos
osm.bus.trips.xml        # demanda buses
osm.sumocfg              # config
osm.poly.xml.gz          # edificios/parques (solo visual)
osm_bbox.osm.xml.gz      # OSM crudo
build.bat / run.bat      # comandos que usó (útiles para reproducir)
```

**Copia esa carpeta a `simulation-api/sim-data/zones/mi-zona/`** para que sea nuestra zona de trabajo. Usa un id corto sin espacios (ej: `el-cortijo`): será el `zone_id` en la API. Tendremos 3-5 zonas, cada una en su carpeta `sim-data/zones/<zone_id>/`.

Si `sumo-gui` funciona, se abre sola. Presiona play y mira: ¿los autos fluyen? ¿hay atochamientos absurdos?

---

## 3. Correr sin interfaz y obtener métricas (30 min)

Todos los comandos desde ahora se ejecutan desde `simulation-api/`.

```bash
time sumo -c sim-data/zones/mi-zona/osm.sumocfg \
  --begin 0 --end 900 \
  --tripinfo-output sim-data/zones/mi-zona/tripinfo.xml \
  --summary-output sim-data/zones/mi-zona/summary.xml \
  --device.emissions.probability 1 \
  --time-to-teleport 120 \
  --no-step-log true
```

- `--end 900`: 15 minutos simulados.
- `--device.emissions.probability 1`: agrega CO₂ por vehículo dentro de `tripinfo.xml` (evita el emission output, que es enorme).
- `--time-to-teleport 120`: si un vehículo queda atascado 2 min, SUMO lo "teletransporta" (evita gridlocks infinitos). **Los teleports son señal de red rota o demanda excesiva.**

### Preguntas que debes responder aquí

1. **¿Cuánto tardó?** Meta: < 30 s reales para 15 min simulados. Si es más, achica la zona o baja la demanda.
2. **¿Cuántos teleports?** Al final de la ejecución SUMO imprime `Teleports: N`. Idealmente < 1-2% de los vehículos.
3. **¿Cuántos vehículos terminaron?** Ver `summary.xml` (último `<step>`, atributo `arrived`).

### Métricas que sacamos de cada archivo

| Métrica (contrato) | Archivo | Cómo |
|---|---|---|
| `avg_travel_time` | `tripinfo.xml` | promedio de `duration` |
| `avg_waiting_time` | `tripinfo.xml` | promedio de `waitingTime` |
| `throughput` | `summary.xml` | `arrived` del último step |
| `co2_total` | `tripinfo.xml` | suma de `<emissions CO2_abs=...>` (mg → kg) |
| `avg_queue_length` | `summary.xml` / queue output | promedio de `halting` (vehículos detenidos), o `--queue-output` |

Script rápido para comprobarlo:

```python
# scripts/parse_metrics.py
import sys
import xml.etree.ElementTree as ET

trips = ET.parse(sys.argv[1]).getroot().findall("tripinfo")
n = len(trips)
avg_tt = sum(float(t.get("duration")) for t in trips) / n
avg_wait = sum(float(t.get("waitingTime")) for t in trips) / n
co2_kg = sum(float(t.find("emissions").get("CO2_abs")) for t in trips) / 1e6

steps = ET.parse(sys.argv[2]).getroot().findall("step")
arrived = int(steps[-1].get("arrived"))
avg_halting = sum(int(s.get("halting")) for s in steps) / len(steps)

print(f"trips={n} avg_travel_time={avg_tt:.1f}s avg_wait={avg_wait:.1f}s "
      f"co2={co2_kg:.1f}kg arrived={arrived} avg_halting={avg_halting:.1f}")
```

```bash
python scripts/parse_metrics.py sim-data/zones/mi-zona/tripinfo.xml sim-data/zones/mi-zona/summary.xml
```

---

## 4. Encontrar ids de edges y semáforos (15 min)

Necesitamos ids reales para las intervenciones.

### Con Python (sumolib)

```python
import sumolib

net = sumolib.net.readNet("sim-data/zones/mi-zona/osm.net.xml.gz")

# Semáforos
for tls in net.getTrafficLights():
    print("TLS", tls.getID(), "conexiones:", len(tls.getConnections()))

# Calles principales (más pistas primero)
edges = sorted(net.getEdges(), key=lambda e: -e.getLaneNumber())
for e in edges[:20]:
    print(e.getID(), e.getName(), "lanes:", e.getLaneNumber(),
          "speed_kmh:", round(e.getSpeed() * 3.6))

# Coordenadas lon/lat (para el GeoJSON del mapa)
e = edges[0]
print([net.convertXY2LonLat(x, y) for x, y in e.getShape()])
```

### Con netedit / sumo-gui

Abre la red, clic derecho sobre una calle o semáforo → muestra el id. Útil para elegir **1 o 2 semáforos simples** (4 fases) para la demo. Evita los `cluster_*` gigantes.

---

## 5. Aplicar intervenciones con TraCI / libsumo (40 min)

**Decisión de diseño:** aplicamos las 4 intervenciones vía API en t=0 en vez de editar XML. Un solo mecanismo, sin regenerar la red.

```python
# scripts/try_intervention.py
import sys
import libsumo as traci   # misma API que `import traci`, pero más rápida

CFG = "sim-data/zones/mi-zona/osm.sumocfg"

def run(label, apply_interventions=None, out_prefix="baseline"):
    traci.start([
        "sumo", "-c", CFG, "--end", "900",
        "--tripinfo-output", f"sim-data/zones/mi-zona/{out_prefix}_tripinfo.xml",
        "--summary-output", f"sim-data/zones/mi-zona/{out_prefix}_summary.xml",
        "--device.emissions.probability", "1",
        "--time-to-teleport", "120",
        "--no-step-log", "true",
    ])
    if apply_interventions:
        apply_interventions()
    while traci.simulation.getMinExpectedNumber() > 0 and traci.simulation.getTime() < 900:
        traci.simulationStep()
    traci.close()
    print(label, "listo")

EDGE = "REEMPLAZAR_EDGE_ID"   # del paso 4
TLS = "REEMPLAZAR_TLS_ID"

def proposed():
    # SPEED_LIMIT: 30 km/h
    traci.edge.setMaxSpeed(EDGE, 30 / 3.6)

    # LANE_CLOSURE: cerrar pista 0
    # traci.lane.setDisallowed(f"{EDGE}_0", ["all"])

    # BUS_LANE: pista 0 solo buses
    # traci.lane.setAllowed(f"{EDGE}_0", ["bus"])

    # TRAFFIC_LIGHT_TIMING: alargar fase 0
    # logic = traci.trafficlight.getAllProgramLogics(TLS)[0]
    # logic.phases[0].duration = 50
    # traci.trafficlight.setProgramLogic(TLS, logic)

run("baseline")
run("propuesto", proposed, out_prefix="proposed")
```

```bash
python scripts/try_intervention.py
python scripts/parse_metrics.py sim-data/zones/mi-zona/baseline_tripinfo.xml sim-data/zones/mi-zona/baseline_summary.xml
python scripts/parse_metrics.py sim-data/zones/mi-zona/proposed_tripinfo.xml sim-data/zones/mi-zona/proposed_summary.xml
```

Notas:
- **Usa la misma `--seed`** (SUMO usa una semilla fija por defecto) para que baseline y propuesto sean comparables: la única diferencia debe ser la intervención.
- `libsumo` no permite dos simulaciones en paralelo en el mismo proceso. El backend usará **un subproceso por simulación**, así no hay problema.
- Para el semáforo, imprime `logic.phases` antes de modificar para ver fases y estados (`GGrr…`).
- Si una intervención "no hace nada" en las métricas, probablemente el edge tiene poco tráfico: elige una calle principal.

**Criterio de éxito: cambiaste algo y `avg_travel_time` se movió.** 🎉

---

## 6. Problemas comunes

| Síntoma | Causa probable | Solución |
|---|---|---|
| `SUMO_HOME is not set` | Variable de entorno | Ver paso 1 |
| Muchos teleports / gridlock | Demanda alta o red rota | Bajar demanda en el wizard; zona más chica; `--time-to-teleport 60` |
| Simulación lenta | Zona grande | Achicar zona; usar `libsumo`; `--no-step-log` |
| Vehículos hacen giros raros | Errores de OSM | Aceptarlo para la hackathon o elegir otra zona |
| `sumo-gui` no abre en Mac | Falta XQuartz | Ver paso 1, o trabajar sin interfaz |
| Intervención sin efecto | Edge con poco tráfico | Elegir una calle con más flujo (`edgeData` muestra flujo por calle) |

---

## 7. Extras para después

- **Métricas por calle** (para `/runs/{id}/edges`): archivo adicional `<edgeData id="e" file="edges.xml" period="900"/>` → `speed`, `waitingTime`, `occupancy` por edge.
- **Animación** (para `/runs/{id}/trajectories`): `--fcd-output fcd.xml --fcd-output.geo true` da lon/lat por vehículo y segundo. Muestrear y limitar antes de enviarlo al front.
- **Regenerar la red sin wizard**: revisa `build.bat` en la carpeta del wizard; tiene el comando `netconvert` exacto.

## Referencias

- Docs: https://sumo.dlr.de/docs/
- osmWebWizard: https://sumo.dlr.de/docs/Tutorials/OSMWebWizard.html
- TraCI: https://sumo.dlr.de/docs/TraCI.html
- Outputs: https://sumo.dlr.de/docs/Simulation/Output/index.html
