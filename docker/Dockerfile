# syntax=docker/dockerfile:1

ARG BUN_VERSION=1.4.5

# Stage 1: Install full workspace dependencies (including Vite/TypeScript) on the native build host
FROM --platform=$BUILDPLATFORM oven/bun:${BUN_VERSION}-slim AS deps
WORKDIR /app

COPY package.json bun.lock ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json

RUN --mount=type=cache,id=vexel-bun-cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile

# Stage 2: Build the Astryx + React 19 static bundle
FROM deps AS build-web
COPY tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY apps/api ./apps/api
COPY apps/web ./apps/web

RUN bun run --cwd apps/web build

# Stage 3: Install strictly API + shared production dependencies (excludes heavy frontend-only packages)
FROM oven/bun:${BUN_VERSION}-slim AS prod-deps
WORKDIR /app

COPY package.json bun.lock ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json

RUN --mount=type=cache,id=vexel-bun-cache,target=/root/.bun/install/cache \
    bun install --frozen-lockfile --production --filter '@vexel/api'

COPY tsconfig.base.json ./tsconfig.base.json
COPY packages/shared/src ./packages/shared/src
COPY apps/api/src ./apps/api/src

RUN find /app/apps/api/src /app/packages/shared/src -type d -name '__tests__' -exec rm -rf {} + \
 && find /app/apps/api/src /app/packages/shared/src -type f -name '*.test.ts' -delete

# Stage 3b: Fetch official standalone 7zz binary (RAR4 + RAR5) for target architecture (zero runtime apt bloat)
FROM --platform=$BUILDPLATFORM debian:bookworm-slim AS sevenzip
ARG TARGETARCH
ARG SEVENZIP_TAG=26.06
ARG SEVENZIP_VERSION=2606
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates curl xz-utils \
 && rm -rf /var/lib/apt/lists/* \
 && case "${TARGETARCH}" in \
      amd64) ARCH_SUFFIX="x64"; EXPECTED_SHA256="2b539cf067b2ad48e1baa5093dbaa8818b73542d1222a0ffde9dc5f2922ea62e" ;; \
      arm64) ARCH_SUFFIX="arm64"; EXPECTED_SHA256="edcc408aacce77da5223728f2eceb5e9f6dc713b8a9df934ad21e2a7f7560627" ;; \
      *) echo "Unsupported TARGETARCH: ${TARGETARCH}" >&2; exit 1 ;; \
    esac \
 && test -n "${EXPECTED_SHA256}" \
 && curl -fsSL "https://github.com/ip7z/7zip/releases/download/${SEVENZIP_TAG}/7z${SEVENZIP_VERSION}-linux-${ARCH_SUFFIX}.tar.xz" -o /tmp/7z.tar.xz \
 && echo "${EXPECTED_SHA256}  /tmp/7z.tar.xz" | sha256sum -c - \
 && mkdir -p /tmp/7z \
 && tar -xJf /tmp/7z.tar.xz -C /tmp/7z 7zz \
 && chmod 0755 /tmp/7z/7zz

# Stage 4: Minimal hardened single-container runtime (linux/amd64 & linux/arm64)
FROM oven/bun:${BUN_VERSION}-slim AS runtime
WORKDIR /app

LABEL org.opencontainers.image.title="Vexel" \
      org.opencontainers.image.description="Self-hosted & cloud-ready file workspace powered by Bun, Hono RPC, Drizzle ORM, and Astryx UI" \
      org.opencontainers.image.source="https://github.com/aleafarrel-id/vexel" \
      org.opencontainers.image.licenses="MIT"

ENV NODE_ENV=production \
    PORT=8080 \
    HOST=0.0.0.0 \
    DATA_DIR=/data \
    SQLITE_PATH=/data/db/vexel.sqlite \
    STATIC_DIR=/app/public \
    TMPDIR=/tmp

RUN groupadd --system --gid 1001 vexel \
 && useradd --system --uid 1001 --gid vexel --shell /sbin/nologin --create-home vexel \
 && mkdir -p /data/db /data/blobs /data/thumbs /data/tmp /data/config /data/backups \
 && chown -R 1001:1001 /data /app

COPY --link --from=prod-deps --chown=1001:1001 /app/node_modules ./node_modules
COPY --link --from=prod-deps --chown=1001:1001 /app/package.json ./package.json
COPY --link --from=prod-deps --chown=1001:1001 /app/tsconfig.base.json ./tsconfig.base.json
COPY --link --from=prod-deps --chown=1001:1001 /app/packages/shared/package.json ./packages/shared/package.json
COPY --link --from=prod-deps --chown=1001:1001 /app/packages/shared/node_modules ./packages/shared/node_modules
COPY --link --from=prod-deps --chown=1001:1001 /app/packages/shared/src ./packages/shared/src
COPY --link --from=prod-deps --chown=1001:1001 /app/apps/api/package.json ./apps/api/package.json
COPY --link --from=prod-deps --chown=1001:1001 /app/apps/api/node_modules ./apps/api/node_modules
COPY --link --from=prod-deps --chown=1001:1001 /app/apps/api/src ./apps/api/src
COPY --link --from=sevenzip /tmp/7z/7zz /usr/local/bin/7zz
COPY --link --from=build-web --chown=1001:1001 /app/apps/web/dist ./public

USER 1001:1001
EXPOSE 8080
VOLUME ["/data"]
STOPSIGNAL SIGTERM

HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD ["bun", "-e", "fetch('http://127.0.0.1:' + (process.env.PORT || '8080') + '/api/health').then((r) => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"]

ENTRYPOINT ["bun", "run"]
CMD ["apps/api/src/index.ts"]
