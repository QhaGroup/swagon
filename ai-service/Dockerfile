# syntax=docker/dockerfile:1
#
# Imagen del Simulation Service: SUMO (imagen oficial de Eclipse) + Node 22 + el código.
#
# Etapas:
#   base → SUMO + Node, sin código
#   dev  → para docker compose: dependencias de desarrollo, el código se monta como volumen
#   prod → la que se despliega (Render, etc.): solo dependencias de producción y el código copiado
#
# IMPORTANTE: usar en tu PC la MISMA versión de SUMO para generar la red (netedit, osmWebWizard),
# o SUMO puede rechazar el .net.xml. Para cambiarla: --build-arg SUMO_VERSION=v1_XX_0

ARG SUMO_VERSION=v1_29_0
ARG NODE_VERSION=22

FROM node:${NODE_VERSION}-bookworm-slim AS node

# ---------- base: SUMO oficial + Node ----------
FROM ghcr.io/eclipse-sumo/sumo:${SUMO_VERSION} AS base

# Node copiado desde la imagen oficial de Node (sus binarios funcionan en Ubuntu).
COPY --from=node /usr/local/bin/node /usr/local/bin/node
COPY --from=node /usr/local/lib/node_modules /usr/local/lib/node_modules
RUN ln -s ../lib/node_modules/npm/bin/npm-cli.js /usr/local/bin/npm \
    && ln -s ../lib/node_modules/npm/bin/npx-cli.js /usr/local/bin/npx \
    && node --version && npm --version && sumo --version | head -1

ENV SUMO_BIN=sumo \
    PORT=5002

WORKDIR /app
EXPOSE 5002

# ---------- dev: para docker compose (código montado, recarga con nodemon) ----------
FROM base AS dev
ENV NODE_ENV=development
COPY package*.json ./
RUN npm ci
CMD ["npm", "run", "dev"]

# ---------- prod: la imagen que se despliega ----------
FROM base AS prod
ENV NODE_ENV=production
COPY package*.json ./
RUN npm ci --omit=dev && npm cache clean --force
COPY . .
RUN mkdir -p runs

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||5002)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["node", "server.js"]
