# Official library image via AWS Public ECR mirror — avoids Docker Hub anonymous
# rate limits (429) in CI (e.g. GitHub Actions).
FROM public.ecr.aws/docker/library/node:26-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY client/package.json client/
# better-sqlite3 ships prebuilt binaries, but npm would still try to compile it
# (it has a binding.gyp) and this image has no build tools, so skip install scripts.
RUN npm ci --ignore-scripts --no-audit --no-fund

FROM deps AS build
COPY server ./server
COPY client ./client
RUN npm run build -w client
RUN npm run build -w server
RUN rm -rf server/public && cp -r client/dist server/public

# Production-only dependencies for the server. Build tools (Vite, TypeScript,
# tsx, Tailwind) and client libraries are bundled at build time, so they are
# neither needed nor shipped at runtime.
FROM public.ecr.aws/docker/library/node:26-alpine AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --ignore-scripts --omit=dev --workspace server --no-audit --no-fund \
  && npm cache clean --force

FROM public.ecr.aws/docker/library/node:26-alpine AS runner
# The app runs as a fixed user and group ID so the data folder's owner never
# changes between image builds. `adduser -S` without -u picks the next free
# system ID: once `apk upgrade` started pulling a busybox that adds the klogd
# user (uid 100, gid 101), the app moved from 100:101 to 101:102 and could no
# longer open its database on existing installs. Keep 101:102, which current
# installs' data folders are owned by.
# (Building yourself? Override with --build-arg APP_UID=... --build-arg APP_GID=....)
ARG APP_UID=101
ARG APP_GID=102
WORKDIR /app
# Create the app user first, with explicit IDs, so packages that add their own
# system users later can't take them. The build fails here if they're taken.
RUN addgroup -S -g "$APP_GID" app \
  && adduser -S -D -H -u "$APP_UID" -G app -s /sbin/nologin app \
  && test "$(id -u app)" = "$APP_UID" && test "$(id -g app)" = "$APP_GID" \
  && mkdir -p /data && chown "$APP_UID:$APP_GID" /data && chmod 700 /data
# Pick up Alpine security fixes published since the base image was built.
RUN apk upgrade --no-cache \
  && apk add --no-cache tzdata \
  && test "$(id -u app)" = "$APP_UID" && test "$(id -g app)" = "$APP_GID"
ENV NODE_ENV=production
# Scheduled transactions run on this clock. Override with TZ (e.g. America/Denver).
ENV TZ=UTC
# App code and dependencies stay owned by root (read-only to the app user);
# only /data, where the SQLite database lives, is writable.
COPY --from=prod-deps /app/node_modules ./node_modules
COPY --from=build /app/server/package.json ./server/package.json
COPY --from=build /app/server/dist ./server/dist
COPY --from=build /app/server/public ./server/public
EXPOSE 4000
WORKDIR /app/server
# Numeric, so Docker and Kubernetes know the exact ID without reading /etc/passwd.
USER ${APP_UID}:${APP_GID}
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "dist/index.js"]
