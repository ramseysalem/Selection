# Static web app served by nginx, which also proxies /api to the server (see docker/nginx.conf).
FROM node:22-alpine AS builder
WORKDIR /app
RUN corepack enable
COPY web/package.json web/pnpm-lock.yaml ./
RUN pnpm install --frozen-lockfile
COPY web/ ./
# VITE_API_URL left empty: the app calls relative /api/... and nginx proxies it.
RUN pnpm build

FROM nginx:alpine
COPY --from=builder /app/dist /usr/share/nginx/html
COPY docker/nginx.conf /etc/nginx/conf.d/default.conf
EXPOSE 80
CMD ["nginx", "-g", "daemon off;"]
