# syntax=docker/dockerfile:1.7
#
# SolarHR for a hosted dev site: ONE image for both services. Build context: the repository root.
# Railway builds a file named exactly `Dockerfile` at the root of the repository by itself (the build
# log says "Using detected Dockerfile!"): no builder setting and no path variable are needed.
#
# The role is chosen when the container starts, by one variable (scripts/start.sh):
#   SOLARHR_ROLE=web      (default) the website, `next start`
#   SOLARHR_ROLE=worker   the background jobs (pg-boss, PDF rendering with Chromium)
# `pnpm release` (migrations and the demo seed) runs in this image as the host's pre-deploy command.
# Runs as the unprivileged `node` user, inside 0.5 GB (heap capped per role: web 320 MB, worker 192 MB).

FROM node:24.22.3-bookworm-slim AS base
ENV PNPM_HOME=/pnpm
ENV PATH="$PNPM_HOME:$PATH"
ENV NEXT_TELEMETRY_DISABLED=1
ENV CI=true
# The image already holds the pinned Node; pnpm must not fetch another one (.npmrc use-node-version).
RUN npm install --global pnpm@10.34.9 --no-fund --no-audit && npm cache clean --force
WORKDIR /app

# Dependencies first (cached until the lockfile changes): fetch into pnpm's store, install offline later.
# The store lives outside /app and stays in this stage: it is not part of the final image.
FROM base AS deps
COPY pnpm-lock.yaml pnpm-workspace.yaml package.json .npmrc ./
RUN sed -i '/^use-node-version/d' .npmrc && pnpm fetch

FROM deps AS build
COPY . .
# DEMO_MODE must be known when the image is built: a demo build renders every page per request so
# the demo banner is on all of them. Railway passes the service's variables to the build as ARGs.
ARG DEMO_MODE=false
# `next build` of this app needs more than Node's default heap (it ran out at the default); the limit
# applies to the build step only, not to the running server.
ENV NODE_OPTIONS=--max-old-space-size=4096
RUN sed -i '/^use-node-version/d' .npmrc \
 && pnpm install --offline --frozen-lockfile \
 && DEMO_MODE=$DEMO_MODE pnpm --filter @solarhr/web build \
 && rm -rf apps/web/.next/cache

FROM base AS run
ENV NODE_ENV=production
# Default heap cap (also for `pnpm release`); scripts/start.sh sets the cap of each role.
ENV NODE_OPTIONS=--max-old-space-size=320
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
COPY --from=build /app /app
# Chromium for the worker's PDFs (playwright-core, same version as the lockfile), with its system libraries.
RUN node packages/core/node_modules/playwright-core/cli.js install --with-deps chromium-headless-shell \
 && chmod -R a+rX /ms-playwright \
 && rm -rf /var/lib/apt/lists/* /root/.cache
# Everything is read-only to the app except Next's own (empty) cache folder.
RUN mkdir -p /app/apps/web/.next/cache && chown node:node /app/apps/web/.next/cache
USER node
# The working folder is the repository root, so the host's pre-deploy command `pnpm release` finds the root script.
WORKDIR /app
EXPOSE 3000 8080
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 CMD ["node", "scripts/healthcheck.mjs"]
# `exec` inside the script: SIGTERM reaches the server (web finishes open requests; the worker finishes
# jobs in flight, closes pg-boss and the browser) and the host sees the real exit status.
CMD ["sh", "scripts/start.sh"]
