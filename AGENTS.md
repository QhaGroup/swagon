# Instrucciones para agentes de IA

Antes de trabajar en este repo, lee:

1. [`docs/faq.md`](docs/faq.md): contexto del producto, qué está implementado y qué no, datos y sus límites. Si contradice al product brief, manda el FAQ.
2. [`contracts/simulation-api.yaml`](contracts/simulation-api.yaml): contrato de la API, fuente de verdad.

Reglas:
- El Impact Score lo calcula `simulation-api` de forma determinista; nadie más lo recalcula.
- No presentar como real algo que no está conectado (IA, más zonas, trayectorias).
- Si un cambio afecta una respuesta del FAQ, actualiza el FAQ en el mismo PR.
- Repo público: cero secretos. Nada de servicios pagados.
