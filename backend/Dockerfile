# syntax=docker/dockerfile:1
# Build context is the repository root (it needs the pnpm lockfile + workspace file).

# ---- base: Node + pnpm (via corepack, pinned by package.json "packageManager") ----
FROM node:22-alpine AS base
ENV PNPM_HOME=/pnpm PATH=/pnpm:$PATH
RUN corepack enable
WORKDIR /repo

# ---- build: install all deps, compile TS, then produce a pruned production bundle ----
FROM base AS build
# Copy only manifests first so the dependency layer is cached until they change.
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY backend/package.json backend/
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm install --frozen-lockfile --filter backend...
COPY backend/ backend/
RUN pnpm --filter backend build
# `pnpm deploy` copies the package with ONLY its production dependencies.
RUN --mount=type=cache,id=pnpm,target=/pnpm/store pnpm --filter backend deploy --prod --legacy /out

# ---- runtime: small image, no compiler, no dev deps, non-root user ----
FROM node:22-alpine AS runtime
ENV NODE_ENV=production
WORKDIR /app
COPY --from=build --chown=node:node /out ./
USER node
EXPOSE 3000
HEALTHCHECK --interval=10s --timeout=3s --start-period=10s --retries=3 \
  CMD wget -qO- http://127.0.0.1:3000/health/live >/dev/null || exit 1
CMD ["node", "dist/api.js"]
