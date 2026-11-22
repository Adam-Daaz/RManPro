# syntax=docker/dockerfile:1
# RMan API — multi-stage image used by Coolify.
# Build context: repository root. Dockerfile at project root.
# Frontend and database/ are copied in on purpose: the API serves frontend/ itself,
# and the pre-deployment migrate.sh needs the SQL files inside the image.

FROM node:24-alpine AS deps
WORKDIR /app
COPY backend/package.json backend/package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

FROM node:24-alpine AS runtime
WORKDIR /app

ENV NODE_ENV=production \
    PORT=3000 \
    TZ=Asia/Riyadh

# postgresql-client: required by database/migrate.sh (Coolify pre-deployment command).
# tini: correct signal handling so the container stops cleanly.
RUN apk add --no-cache postgresql-client tini

COPY --from=deps /app/node_modules ./node_modules
COPY backend/package.json ./
COPY backend/ ./
COPY frontend ./frontend
COPY database ./database

RUN chown -R node:node /app
USER node

EXPOSE 3000

# Uses the same /health contract as Coolify's health check (no curl in the image).
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

ENTRYPOINT ["/sbin/tini", "--"]
# No demo data by default: 05_seed.sql only runs when RUN_SEED=true|1 (local dev).
CMD ["sh", "-c", "if [ \"${RUN_SEED:-false}\" = \"true\" ] || [ \"${RUN_SEED:-false}\" = \"1\" ]; then ./database/migrate.sh --with-seed; else ./database/migrate.sh; fi && node src/index.js"]
