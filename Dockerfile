/**
 * Dockerfile
 *
 * Multi-stage build — the industry standard pattern.
 *
 * Stage 1 (builder): Full Bun image, installs deps, builds UI, compiles binary
 * Stage 2 (runner):  Minimal image, copies only the compiled binary + assets
 *
 * Why multi-stage?
 * ─────────────────
 * The builder stage needs: Bun, Node, npm, git, build tools (~800MB)
 * The final image needs:   just the compiled binary (~50MB total)
 *
 * Without multi-stage, your production image is 800MB.
 * With multi-stage, it's ~50MB. Smaller image = faster deploys,
 * smaller attack surface, lower storage costs.
 *
 * MNC practice: Every company running containers uses multi-stage builds.
 * It's not optional at scale — a 800MB image pulled on every deploy
 * across 100 instances adds up fast.
 */

# ── Stage 1: Builder ──────────────────────────────────────────────────────
FROM oven/bun:1 AS builder

WORKDIR /app

# Copy dependency manifests first (Docker layer caching)
# If only source code changes (not package.json), this layer is cached
# and `bun install` is skipped on the next build — much faster CI.
COPY package.json bun.lockb ./
COPY packages/ui/package.json ./packages/ui/

# Install all dependencies (including devDependencies needed for build)
RUN bun install --frozen-lockfile

# Copy source code
COPY . .

# Build the React admin UI into a static bundle
# The output goes to packages/ui/dist/
RUN bun run build:ui

# Compile the gateway + embedded UI into a single standalone binary.
# --compile: embed the Bun runtime into the binary (zero runtime deps)
# The binary will serve the UI from the embedded filesystem.
RUN bun build src/index.ts \
    --compile \
    --outfile dist/llm-gateway \
    --asset-naming "[name].[ext]"

# ── Stage 2: Runner ───────────────────────────────────────────────────────
FROM debian:bookworm-slim AS runner

# Install only what's needed at runtime
# ca-certificates: for TLS (HTTPS calls to provider APIs)
# curl: for health checks in Docker Compose / orchestrators
RUN apt-get update && apt-get install -y --no-install-recommends \
    ca-certificates \
    curl \
    && rm -rf /var/lib/apt/lists/*

# Run as non-root user — security best practice
# Never run production containers as root
RUN groupadd -r gateway && useradd -r -g gateway gateway

WORKDIR /app

# Copy only the compiled binary from the builder stage
# Everything else (node_modules, source, build tools) is left behind
COPY --from=builder /app/dist/llm-gateway ./llm-gateway

# Create the data directory for SQLite (will be mounted as a volume)
RUN mkdir -p /data && chown gateway:gateway /data

USER gateway

# Expose the gateway port
EXPOSE 8080

# Health check — Docker will restart the container if this fails
HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
    CMD curl -f http://localhost:8080/health || exit 1

# The entrypoint is the compiled binary — no Bun/Node needed
ENTRYPOINT ["./llm-gateway"]
