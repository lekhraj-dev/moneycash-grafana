# ── Stage 0: Base (pins npm for every stage) ──
FROM node:22-trixie-slim AS base
RUN npm install -g npm@12.2.1 --no-audit --no-fund

# ── Stage 1: Install dependencies ──
FROM base AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
# --strict-allow-scripts fails the build on any dependency install script that
# `allowScripts` in package.json does not list (npm 12 would skip it and exit 0).
# The sentry-cli check fails early if its postinstall did not install the binary,
# which withSentryConfig needs to upload source maps.
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund --strict-allow-scripts \
    && ./node_modules/.bin/sentry-cli --version

# ── Stage 2: Build ──
FROM base AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .

# next.config must have: output: 'standalone'
ENV NEXT_TELEMETRY_DISABLED=1
# Overrides any NEXT_DIST_DIR in .env — the runner stage copies from .next.
ENV NEXT_DIST_DIR=.next
# Cache mount persists Next's webpack/SWC build cache across builds — cuts
# rebuild time significantly when only a few files changed.
RUN --mount=type=cache,target=/app/.next/cache npm run build

# ── Stage 3: Production runtime ──
# Distroless has Node only: no shell, package manager or OS tools, and it already
# runs as non-root (uid 65532). Its entrypoint is `node`.
FROM gcr.io/distroless/nodejs22-debian13:nonroot AS runner
WORKDIR /app

ENV NODE_ENV=production

# Ownership is set per-COPY (--chown) rather than a trailing `chown -R /app`,
# which would rewrite the whole standalone output into one large new layer
# on every build.
COPY --from=builder --chown=65532:65532 /app/.next/standalone ./
COPY --from=builder --chown=65532:65532 /app/.next/static ./.next/static
COPY --from=builder --chown=65532:65532 /app/public ./public

EXPOSE 3010

ENV PORT=3010
ENV HOSTNAME="0.0.0.0"

CMD ["server.js"]
