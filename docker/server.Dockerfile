# API server + AI worker image (same image, different command). Build context: repo root.
#   docker build -f docker/server.Dockerfile -t outfit-matcher-server .
FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable
COPY server/package.json server/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY server/tsconfig.json ./
COPY server/src ./src
RUN pnpm build

FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production
RUN corepack enable
COPY server/package.json server/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile --prod
COPY --from=builder /app/dist ./dist
COPY server/migrations ./migrations
USER node
EXPOSE 3000
# Default: API. The worker service overrides this with ["node", "dist/worker.js"].
CMD ["node", "dist/index.js"]
