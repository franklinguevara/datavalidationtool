# DVT image (SPEC §13.1). Build for Fargate:  docker build --platform linux/amd64 -t dvt .
# Behind a TLS-inspecting proxy, put its root CA in docker/certs/ first (see docker/certs/README.md).
ARG NODE_IMAGE=node:22-bookworm-slim
# Public Amazon RDS CA bundle, trusted at runtime so DATABASE_URL can use sslmode=verify-full&sslaccept=strict (D-041).
ARG RDS_CA_BUNDLE_URL=https://truststore.pki.rds.amazonaws.com/global/global-bundle.pem

# ── base: build-time tooling + optional corporate CA (never reaches the runtime stage) ──
FROM ${NODE_IMAGE} AS base
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates openssl \
 && rm -rf /var/lib/apt/lists/*
COPY docker/certs/ /usr/local/share/ca-certificates/extra/
RUN update-ca-certificates
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt \
    NEXT_TELEMETRY_DISABLED=1
WORKDIR /app

# ── deps: full install (postinstall runs prisma generate, which needs the schema) ──
FROM base AS deps
COPY package.json package-lock.json prisma.config.ts ./
COPY prisma ./prisma
RUN npm ci --no-audit --no-fund

# ── prisma-cli: just the Prisma CLI (same version as the app) for `migrate deploy` at boot ──
FROM base AS prisma-cli
WORKDIR /opt/prisma-cli
COPY --from=deps /app/node_modules/prisma/package.json /tmp/prisma.json
COPY --from=deps /app/node_modules/dotenv/package.json /tmp/dotenv.json
RUN npm init -y >/dev/null \
 && npm install --omit=dev --no-audit --no-fund \
      "prisma@$(node -p "require('/tmp/prisma.json').version")" \
      "dotenv@$(node -p "require('/tmp/dotenv.json').version")"
COPY prisma.config.ts ./
COPY prisma ./prisma

# ── build: next build with output 'standalone' (no runtime env or secrets needed, D-037) ──
FROM base AS build
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

# ── rds-ca: the RDS bundle split into one certificate per file (update-ca-certificates needs that) ──
FROM base AS rds-ca
ARG RDS_CA_BUNDLE_URL
ADD ${RDS_CA_BUNDLE_URL} /tmp/rds-global-bundle.pem
RUN mkdir -p /out \
 && awk '/-----BEGIN CERTIFICATE-----/{n++} n{print > ("/out/rds-ca-" n ".crt")}' /tmp/rds-global-bundle.pem \
 && test "$(ls /out | wc -l)" -gt 0

# ── runtime ──
FROM ${NODE_IMAGE} AS runtime
COPY --from=rds-ca /out/ /usr/local/share/ca-certificates/amazon-rds/
RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates openssl \
 && rm -rf /var/lib/apt/lists/* \
 && update-ca-certificates \
 && groupadd --system --gid 1001 nextjs \
 && useradd --system --uid 1001 --gid nextjs --no-create-home nextjs
# Node.js reads only its bundled CAs; point it at the system store (Debian CAs + Amazon RDS).
ENV NODE_EXTRA_CA_CERTS=/etc/ssl/certs/ca-certificates.crt \
    NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    PORT=3000 \
    HOSTNAME=0.0.0.0
WORKDIR /app
COPY --from=build --chown=nextjs:nextjs /app/.next/standalone ./
COPY --from=build --chown=nextjs:nextjs /app/.next/static ./.next/static
COPY --from=prisma-cli /opt/prisma-cli /opt/prisma-cli
COPY docker/entrypoint.sh /usr/local/bin/dvt-entrypoint
RUN chmod 0755 /usr/local/bin/dvt-entrypoint
USER nextjs
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:3000/api/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
ENTRYPOINT ["/usr/local/bin/dvt-entrypoint"]
