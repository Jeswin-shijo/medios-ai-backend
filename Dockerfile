# syntax=docker/dockerfile:1
# MediOS API — production image.
#   docker build -t medios-api .
#   docker run --env-file .env -e MONGODB_URI=mongodb://<host>:27017/medios_hospital -p 4000:4000 medios-api
# Or with the database: docker compose --profile app up -d --build

# 1. Build: all dependencies, compile TypeScript to dist/
FROM node:22-alpine AS build
WORKDIR /app
COPY package.json package-lock.json ./
# EXTRA_CA: a root certificate the build must trust when an antivirus or proxy inspects HTTPS
# (Avast "HTTPS scanning" here). Passed as a build secret, so it never ends up in the image.
RUN --mount=type=secret,id=extra_ca NODE_EXTRA_CA_CERTS=/run/secrets/extra_ca npm ci
COPY tsconfig*.json nest-cli.json ./
COPY src ./src
RUN npm run build && npm prune --omit=dev

# 2. Run: compiled code and production dependencies only, as a non-root user
FROM node:22-alpine
WORKDIR /app
ENV NODE_ENV=production \
    PORT=4000 \
    TZ=Asia/Kolkata
COPY --from=build --chown=node:node /app/package.json ./
COPY --from=build --chown=node:node /app/node_modules ./node_modules
COPY --from=build --chown=node:node /app/dist ./dist
USER node
EXPOSE 4000
HEALTHCHECK --interval=30s --timeout=5s --start-period=40s --retries=3 \
  CMD wget -qO- "http://127.0.0.1:${PORT}/api/health" >/dev/null || exit 1
CMD ["node", "dist/main"]
