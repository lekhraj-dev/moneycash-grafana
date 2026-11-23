# ── Stage 0: Base (pins npm for every stage) ──
FROM node:22-trixie-slim AS base
# Slim images exclude /usr/share/man; xz-utils then warns in update-alternatives.
# Re-include man1 for apt installs (stripped again in the runner stage).
RUN printf 'path-include /usr/share/man/man1/*\n' > /etc/dpkg/dpkg.cfg.d/include-man1 \
    && npm install -g npm@12.2.1 --no-audit --no-fund

# ── Stage 1: Build ──
FROM base AS builder
WORKDIR /app

# Native build tools for @tensorflow/tfjs-node (face-api Aadhaar↔selfie match) and bcrypt.
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends \
    build-essential \
    python3 \
    make \
    g++ \
    ca-certificates

COPY package.json package-lock.json* ./
# npm 12 skips dependency install scripts that `allowScripts` in package.json does not
# list. --strict-allow-scripts fails the build on any unreviewed script instead of
# skipping it and exiting 0.
RUN --mount=type=cache,target=/root/.npm npm ci --no-audit --no-fund --strict-allow-scripts
COPY . .
ENV DATABASE_URL="mysql://dummy:dummy@localhost:3306/dummy"
RUN --mount=type=cache,target=/root/.cache/prisma npx prisma generate --config prisma.config.ts
RUN npm run build

# Strip devDependencies in place instead of a second `npm ci --omit=dev` —
# avoids rebuilding native modules (tfjs-node, bcrypt) a second time.
RUN npm prune --omit=dev

# ── Stage 2: Chrome for PDF generation ──
# Pinned build with a checksum: a changed download fails the image build.
# To update, change the version in the URL and replace the SHA-256 together.
FROM node:22-trixie-slim AS chrome
# Same man1 include as base — this stage does not inherit from base.
RUN printf 'path-include /usr/share/man/man1/*\n' > /etc/dpkg/dpkg.cfg.d/include-man1
ADD --checksum=sha256:547dcd374e02961bf998f6046a267644f8502225c36bb78ca307dab32a0b3eb4 \
    https://storage.googleapis.com/chrome-for-testing-public/156.0.8078.80/linux64/chrome-headless-shell-linux64.zip \
    /tmp/chrome.zip
RUN apt-get update && apt-get install -y --no-install-recommends unzip \
    && unzip -q /tmp/chrome.zip -d /opt

# ── Stage 3: Production runtime ──
FROM node:22-trixie-slim AS runner
WORKDIR /app

# Same man1 include as base — this stage does not inherit from base.
RUN printf 'path-include /usr/share/man/man1/*\n' > /etc/dpkg/dpkg.cfg.d/include-man1

# Package managers are build-time only; dropping them removes their bundled
# dependencies from the runtime image and from image scans.
RUN rm -rf /usr/local/lib/node_modules /opt/yarn-* \
    /usr/local/bin/npm /usr/local/bin/npx /usr/local/bin/corepack \
    /usr/local/bin/yarn /usr/local/bin/yarnpkg

# Chrome runtime libraries + fonts for PDF generation; libstdc++ for tfjs-node / face-api.
RUN --mount=type=cache,target=/var/cache/apt,sharing=locked \
    --mount=type=cache,target=/var/lib/apt,sharing=locked \
    apt-get update && apt-get install -y --no-install-recommends \
    libasound2t64 \
    libatk-bridge2.0-0t64 \
    libatk1.0-0t64 \
    libatspi2.0-0t64 \
    libdbus-1-3 \
    libdrm2 \
    libgbm1 \
    libglib2.0-0t64 \
    libnspr4 \
    libnss3 \
    libx11-6 \
    libxcb1 \
    libxcomposite1 \
    libxdamage1 \
    libxext6 \
    libxfixes3 \
    libxkbcommon0 \
    libxrandr2 \
    fontconfig \
    fonts-liberation \
    fonts-noto \
    fonts-noto-color-emoji \
    fonts-indic \
    ca-certificates \
    libstdc++6 \
    && apt-get upgrade -y --no-install-recommends \
    && dpkg --purge --force-depends \
       mesa-libgallium libllvm19 libxml2 libelf1t64 \
    && rm -rf /usr/share/man

# Separate step: apt's purge script cannot delete /var/cache/apt while it is a cache mount.
# Also remove leftover apt dirs so dpkg does not warn that /var/log/apt and
# /etc/apt/sources.list.d are non-empty.
RUN dpkg --purge --force-depends --force-remove-essential apt libapt-pkg7.0 \
    && rm -rf /var/lib/apt /var/cache/apt /var/log/apt /etc/apt

# `apt-get upgrade` pulls Debian security fixes newer than the base image.
# The purge removes packages the API never loads, so they are not in image scans:
# - mesa-libgallium, libllvm19, libxml2, libelf1t64: Mesa's software GPU driver. libgbm.so.1
#   does not link it (it loads it with dlopen for GPU rendering only), and Chrome runs with
#   --disable-gpu. fontconfig uses expat, not libxml2.
# Keep system OpenSSL (libssl3t64): Prisma's migrate schema-engine dynamically links
# libssl.so.3 / libcrypto.so.3. Node and Chrome still use their own TLS stacks for HTTP.
# - apt: build-time only. Do not add apt-get after this line; the image has no package manager.
# The checks below fail the build if this leaves Chrome, libgbm, fontconfig, or the Prisma
# schema-engine with a missing library, or no Hindi font.

COPY --from=chrome /opt/chrome-headless-shell-linux64 /opt/chrome

ENV NODE_ENV=production
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
ENV PUPPETEER_EXECUTABLE_PATH=/opt/chrome/chrome-headless-shell

# Create non-root user
RUN groupadd -r appuser && useradd -r -g appuser -m appuser

# Ownership is set per-COPY (--chown) rather than a trailing `chown -R /app`,
# which would rewrite the whole node_modules tree (~1.4GB) into one huge new
# layer on every build and roughly double image export time.

# Copy production dependencies (includes @tensorflow/tfjs-node + @vladmandic/face-api models)
COPY --from=builder --chown=appuser:appuser /app/node_modules ./node_modules

# Copy built app (output is build/, not dist/)
COPY --from=builder --chown=appuser:appuser /app/build ./build
COPY --from=builder --chown=appuser:appuser /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=builder --chown=appuser:appuser /app/prisma ./prisma
COPY --from=builder --chown=appuser:appuser /app/prisma.config.ts ./
COPY --from=builder --chown=appuser:appuser /app/package.json ./

# Copy assets (loan document templates, etc.)
COPY --from=builder --chown=appuser:appuser /app/assets ./assets

# Fail the build if Chrome, libgbm, fontconfig, or Prisma's migrate schema-engine has a
# missing shared library, or fontconfig has no Hindi font. schema-engine is checked after
# node_modules are copied because it lives under @prisma/engines.
RUN schema_engine="$(ls /app/node_modules/@prisma/engines/schema-engine-* 2>/dev/null | head -n 1)" \
    && if [ -z "$schema_engine" ]; then echo "Prisma schema-engine binary not found"; exit 1; fi \
    && missing="$(for f in /opt/chrome/chrome-headless-shell /usr/lib/x86_64-linux-gnu/libgbm.so.1 /usr/lib/x86_64-linux-gnu/libfontconfig.so.1 "$schema_engine"; do ldd "$f" | grep 'not found'; done || true)" \
    && if [ -n "$missing" ]; then echo "Missing libraries:"; echo "$missing"; exit 1; fi \
    && fc-list :lang=hi family | grep -q . || { echo "fontconfig found no Hindi font"; exit 1; }

# Signing PFX is not in the image. The API task writes it here at start.
RUN install -d -o appuser -g appuser /app/storage/digital-signin

USER appuser

EXPOSE 4001

# Migrate → start.
# The resolve step clears the failed-state record left by the 2026-10-13 partial run so the
# (now idempotent) migration re-applies; it is a no-op error once that migration has succeeded.
CMD ["sh", "-c", "./node_modules/.bin/prisma migrate resolve --rolled-back 20260930120000_lead_customer_type --config prisma.config.ts || true; ./node_modules/.bin/prisma migrate deploy --config prisma.config.ts && node build/src/main.js"]