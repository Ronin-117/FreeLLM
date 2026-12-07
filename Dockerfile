# ── Stage 1: Builder ──────────────────────────────────────────────────────
FROM node:22-alpine AS builder

WORKDIR /app

# Copy workspace manifests first for layer caching
COPY package.json package-lock.json* ./
COPY packages/ui/package.json ./packages/ui/

# Install all dependencies (including workspace UI devDependencies)
RUN npm install

# Copy application source
COPY tsconfig.json ./
COPY src ./src
COPY packages ./packages

# Build static React UI into /app/dist/ui
RUN npm run build:ui

# Remove devDependencies and UI build artifacts from node_modules for lean runtime
RUN npm prune --omit=dev

# ── Stage 2: Runtime (Megham / gVisor non-root UID 1000) ──────────────────
FROM node:22-alpine AS runner

WORKDIR /app

# Ensure /app/data exists and is writable by UID/GID 1000 (Megham PVC mount point)
RUN mkdir -p /app/data && chown -R 1000:1000 /app

# Copy runtime files owned by UID/GID 1000
COPY --from=builder --chown=1000:1000 /app/package.json ./package.json
COPY --from=builder --chown=1000:1000 /app/tsconfig.json ./tsconfig.json
COPY --from=builder --chown=1000:1000 /app/node_modules ./node_modules
COPY --from=builder --chown=1000:1000 /app/src ./src
COPY --from=builder --chown=1000:1000 /app/dist/ui ./dist/ui

# Drop privileges to unprivileged user (UID 1000 / GID 1000 for gVisor & K3s)
USER 1000:1000

ARG APP_VERSION=""
ARG BUILD_SHA=""

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8000 \
    DATA_DIR=/app/data \
    APP_VERSION=${APP_VERSION} \
    BUILD_SHA=${BUILD_SHA}

EXPOSE 8000

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8000) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["./node_modules/.bin/tsx", "src/index.ts"]
