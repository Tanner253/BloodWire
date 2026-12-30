# Build with the BloodWire directory as context. See Dockerfile.dockerignore.
FROM node:22-bookworm-slim AS runtime-deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci --omit=dev --ignore-scripts --no-fund --no-audit

FROM node:22-bookworm-slim
WORKDIR /app
ENV NODE_ENV=production
COPY --from=runtime-deps /app/node_modules/ws/ ./node_modules/ws/
COPY package.json host.mjs hub.mjs game.mjs tickets.mjs ./
COPY web/client.js web/wire.js web/core.js web/pins.js web/wirecore.wasm ./web/
COPY template/game.mjs ./template/
COPY template/public/index.html template/public/main.js template/public/art.js template/public/move.js template/public/style.css ./template/public/
COPY deployment/health.mjs ./deployment/
USER node
EXPOSE 9443
STOPSIGNAL SIGTERM
HEALTHCHECK --interval=20s --timeout=4s --start-period=5s --retries=3 CMD ["node","deployment/health.mjs"]
ENTRYPOINT ["node","--max-old-space-size=256","host.mjs"]
