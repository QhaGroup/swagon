FROM python:3.12-slim

COPY --from=ghcr.io/astral-sh/uv:0.5.11 /uv /bin/uv

WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    PATH="/app/.venv/bin:$PATH"

# INSTALL_SUMO=true (default) instala SUMO; false = imagen liviana solo con engine fake.
ARG INSTALL_SUMO=true

# WeasyPrint (PDF del informe): pango + fuentes. Siempre, también en la imagen liviana.
# IBM Plex Sans/Mono (OFL) va vendorizada en app/reports/fonts (no existe el paquete fonts-ibm-plex en Debian 13);
# fonts-dejavu-core queda como respaldo de glifos (▲ ▼ ⚠ ✕ ✓).
RUN apt-get update && apt-get install -y --no-install-recommends \
      libpango-1.0-0 libpangoft2-1.0-0 libharfbuzz0b libharfbuzz-subset0 libfontconfig1 fonts-dejavu-core \
    && rm -rf /var/lib/apt/lists/*

# Librerías del sistema que necesitan los binarios de eclipse-sumo (aunque corra sin GUI).
RUN if [ "$INSTALL_SUMO" = "true" ]; then \
      apt-get update && apt-get install -y --no-install-recommends \
        libx11-6 libxext6 libxrender1 libgl1 libatomic1 libexpat1 \
      && rm -rf /var/lib/apt/lists/*; \
    fi

COPY pyproject.toml uv.lock ./
RUN if [ "$INSTALL_SUMO" = "true" ]; then \
      uv sync --frozen --no-dev --extra sumo; \
    else \
      uv sync --frozen --no-dev; \
    fi

COPY app ./app

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
