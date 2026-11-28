# syntax=docker/dockerfile:1

FROM oven/bun:1-slim AS deps
WORKDIR /app
COPY package.json bun.lock* ./
COPY packages/shared/package.json ./packages/shared/package.json
COPY apps/api/package.json ./apps/api/package.json
COPY apps/web/package.json ./apps/web/package.json
RUN bun install --frozen-lockfile || bun install

FROM deps AS build-web
COPY tsconfig.base.json ./
COPY packages/shared ./packages/shared
COPY apps/api ./apps/api
COPY apps/web ./apps/web
RUN bun run --cwd apps/web build

FROM oven/bun:1-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production
ENV PORT=8080
ENV HOST=0.0.0.0
ENV DATA_DIR=/data

RUN groupadd --gid 1001 vexel && useradd --uid 1001 --gid vexel --shell /bin/sh --create-home vexel \
  && mkdir -p /data/db /data/blobs /data/thumbs /data/tmp /data/config \
  && chown -R vexel:vexel /data /app

COPY --from=deps --chown=vexel:vexel /app/node_modules ./node_modules
COPY --from=deps --chown=vexel:vexel /app/package.json ./package.json
COPY --chown=vexel:vexel tsconfig.base.json ./tsconfig.base.json
COPY --chown=vexel:vexel packages/shared ./packages/shared
COPY --chown=vexel:vexel apps/api ./apps/api
COPY --from=build-web --chown=vexel:vexel /app/apps/web/dist ./public

USER vexel
EXPOSE 8080
VOLUME ["/data"]

HEALTHCHECK --interval=30s --timeout=5s --retries=3 \
  CMD bun -e "fetch('http://localhost:8080/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

CMD ["bun", "run", "apps/api/src/index.ts"]
