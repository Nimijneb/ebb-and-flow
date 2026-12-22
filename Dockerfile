# Official library image via AWS Public ECR mirror — avoids Docker Hub anonymous
# rate limits (429) in CI (e.g. GitHub Actions).
FROM public.ecr.aws/docker/library/node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --no-audit --no-fund

FROM deps AS build
COPY server ./server
COPY client ./client
RUN npm run build -w client
RUN npm run build -w server
RUN rm -rf server/public && cp -r client/dist server/public

# Production-only dependencies for the server. Build tools (Vite, TypeScript,
# tsx, Tailwind) and client libraries are bundled at build time, so they are
# neither needed nor shipped at runtime.
FROM public.ecr.aws/docker/library/node:22-alpine AS prod-deps
WORKDIR /app
COPY package.json package-lock.json ./
COPY server/package.json server/
COPY client/package.json client/
RUN npm ci --omit=dev --workspace server --no-audit --no-fund \
  && npm cache clean --force

FROM public.ecr.aws/docker/library/node:22-alpine AS runner
WORKDIR /app
# Pick up Alpine security fixes published since the base image was built.
RUN apk upgrade --no-cache \
  && apk add --no-cache tzdata \
  && addgroup -S app && adduser -S app -G app \
  && mkdir -p /data && chown app:app /data && chmod 700 /data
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
USER app
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "-e", "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"]
CMD ["node", "dist/index.js"]
