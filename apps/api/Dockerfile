# syntax=docker/dockerfile:1

# QuestPal API: one NestJS process. The client is on Vercel (spec §13, D27).
#
# Built off the droplet (the deploy runner) from the repo root and shipped with
# `docker save | ssh docker load`; the droplet has no memory to spare for a build.
#
#   docker build -f apps/api/Dockerfile -t questpal .
#   pnpm smoke:docker     # build, run with the droplet's settings and check it

# ---- build: the API and the workspace packages it imports, then a pruned production copy
FROM node:26-slim AS build
WORKDIR /repo
# Node 26 ships without corepack; pin pnpm to package.json's packageManager.
COPY package.json ./
RUN npm install -g --no-audit --no-fund "$(node -p "require('./package.json').packageManager")"
COPY pnpm-lock.yaml pnpm-workspace.yaml tsconfig.base.json ./
COPY apps/api/package.json apps/api/
COPY packages/shared/package.json packages/shared/
COPY packages/rules/package.json packages/rules/
COPY packages/prompts/package.json packages/prompts/
RUN pnpm install --frozen-lockfile --filter "@questpal/api..."
COPY apps/api apps/api
COPY packages packages
RUN pnpm --filter "@questpal/api..." run build \
 && pnpm --filter @questpal/api deploy --prod /out

# ---- runtime
FROM node:26-slim AS runtime
WORKDIR /app
# NODE_OPTIONS keeps V8's heap under deploy/compose.deploy.yaml's mem_limit (320m), so it
# collects before the container is killed; compose sets the same value. SPEC-QUESTION: DECISIONS 18 (unmeasured until F81).
ENV NODE_ENV=production \
    PORT=3001 \
    NODE_OPTIONS=--max-old-space-size=192

COPY --from=build /out/package.json ./
COPY --from=build /out/node_modules ./node_modules
COPY --from=build /out/dist ./dist
# Drizzle migrations, run at start-up before the app listens (src/db/database.ts).
COPY --from=build /out/drizzle ./drizzle

# The official image ships an unprivileged `node` user (uid 1000). Files stay root-owned, read-only to it.
USER node
EXPOSE 3001

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+process.env.PORT+'/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

# Node runs as PID 1, so src/main.ts handles SIGTERM itself (no default action for PID 1).
CMD ["node", "dist/main.js"]
