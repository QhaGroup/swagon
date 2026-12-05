FROM python:3.12-slim

COPY --from=ghcr.io/astral-sh/uv:0.5.11 /uv /bin/uv

WORKDIR /app
ENV UV_COMPILE_BYTECODE=1 \
    UV_LINK_MODE=copy \
    PATH="/app/.venv/bin:$PATH"

# INSTALL_SUMO=true instala eclipse-sumo + libsumo (imagen más pesada).
ARG INSTALL_SUMO=false

COPY pyproject.toml uv.lock ./
RUN if [ "$INSTALL_SUMO" = "true" ]; then \
      uv sync --frozen --no-dev --extra sumo; \
    else \
      uv sync --frozen --no-dev; \
    fi

COPY app ./app

EXPOSE 8000
CMD ["uvicorn", "app.main:app", "--host", "0.0.0.0", "--port", "8000"]
