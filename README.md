# Swagon: Digital Twin de movilidad urbana

Evalúa cambios en infraestructura vial **antes** de implementarlos: el usuario propone una intervención (semáforos, cierre de pista, velocidad, pista bus), el sistema la simula con **SUMO** sobre una zona real de **OpenStreetMap**, compara contra la situación actual y un **agente IA** explica los resultados.

- ❓ **[FAQ interno](docs/faq.md)**: fuente de verdad del equipo (qué es real, datos, Impact Score, preguntas del jurado). Empieza aquí.
- 📄 **[Product brief y customer journey](docs/product-brief.md)**: visión, persona, alcance de la demo y guion.
- 🏗️ **[Arquitectura](docs/architecture.md)**: servicios, responsabilidades, SUMO, IA, flujos y decisiones.

## Monorepo

| Carpeta | Qué es | Stack |
|---|---|---|
| [`docs/`](docs/) | Product brief, guion de demo | Markdown |
| [`contracts/`](contracts/) | Contratos OpenAPI compartidos entre servicios | OpenAPI 3.1 |
| [`simulation-api/`](simulation-api/) | Orquestación de escenarios y simulación | Python, FastAPI, SUMO |
| [`ai-service/`](ai-service/) | Agente IA que explica y recomienda | por definir |
| [`frontend/`](frontend/) | Mapa, escenarios y resultados | por definir |

```
frontend ──► simulation-api ──► SUMO
   │              ▲
   └──► ai-service┘   (el agente consulta comparaciones y puede crear/simular escenarios)
```

## Levantar

```bash
cp ai-service/.env.example ai-service/.env   # poner OPENAI_API_KEY (nunca se sube a git)
docker compose up --build          # simulation-api (:8000) + ai-service (:5002), conectados
# solo simulation-api, sin IA (fallback determinista): AI_SERVICE_URL= docker compose up --build simulation-api
INSTALL_SUMO=false docker compose up --build   # alternativa liviana: solo engine fake
```

- Swagger: http://localhost:8000/docs
- Contrato: [`contracts/simulation-api.yaml`](contracts/simulation-api.yaml)

## Trabajar contra el contrato sin backend

```bash
npx @stoplight/prism-cli mock contracts/simulation-api.yaml   # mock en http://localhost:4010
```

## Reglas del monorepo

- **El contrato manda.** Cambios a `contracts/` se avisan al equipo antes de mergear.
- Cada servicio tiene su propio README, Dockerfile y dependencias.
- Nada de secretos en el repo (es público): usar `.env` (ignorado) y documentar en `.env.example`.
