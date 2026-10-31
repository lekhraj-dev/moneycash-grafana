# ── Stage 0: Base (pins npm for every stage) ──
FROM node:22-bookworm-slim AS base
RUN npm install -g npm@12.2.1 --no-audit --no-fund

# ── Stage 1: Install dependencies ──
FROM base AS deps
WORKDIR /app
COPY package.json package-lock.json* ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund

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
FROM node:22-bookworm-slim AS runner
WORKDIR /app

# Package managers are build-time only; dropping them removes their bundled
# dependencies from the runtime image and from image scans.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /usr/local/bin/yarn /usr/local/bin/yarnpkg

ENV NODE_ENV=production

# Create non-root user
RUN groupadd -r appuser && useradd -r -g appuser -m appuser

# Ownership is set per-COPY (--chown) rather than a trailing `chown -R /app`,
# which would rewrite the whole standalone output into one large new layer
# on every build.
COPY --from=builder --chown=appuser:appuser /app/.next/standalone ./
COPY --from=builder --chown=appuser:appuser /app/.next/static ./.next/static
COPY --from=builder --chown=appuser:appuser /app/public ./public

USER appuser

EXPOSE 3011

ENV PORT=3011
ENV HOSTNAME="0.0.0.0"

CMD ["node", "server.js"]
