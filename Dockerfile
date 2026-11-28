# syntax=docker/dockerfile:1

# ---- 1. Install all dependencies (cached unless a package.json / lockfile changes)
FROM node:22-slim AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci

# ---- 2. Production build of the API (tsc) and the web app (vite)
FROM deps AS build
COPY . .
RUN npm run build

# ---- 3. Production-only dependencies for the API
FROM node:22-slim AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
RUN npm ci --omit=dev --workspace apps/api && npm cache clean --force

# ---- 4. Runtime image: API serves the built SPA from the same origin
FROM node:22-slim AS runtime
ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=3003 \
    WEB_DIST_DIR=/app/apps/web/dist \
    PGLITE_DATA_DIR=/app/data/pglite
WORKDIR /app
COPY --from=prod-deps /app ./
COPY --from=build /app/apps/api/dist ./apps/api/dist
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY apps/api/drizzle ./apps/api/drizzle
RUN mkdir -p /app/data && chown -R node:node /app/data
USER node
# Create, migrate and seed the embedded database at build time. PGlite's first-time setup needs ~800 MB,
# which would crash a 512 MB instance; reopening an existing database needs far less (~370 MB).
# No admin account is created here: it is added at startup from the runtime ADMIN_PASSWORD.
RUN SESSION_SECRET=build-time-only-placeholder-secret-not-used-at-runtime \
    node apps/api/dist/scripts/seed.js
# Keep the JS heap small so the whole process fits comfortably in 512 MB.
ENV NODE_OPTIONS=--max-old-space-size=160
EXPOSE 3003
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:3003/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "apps/api/dist/index.js"]
