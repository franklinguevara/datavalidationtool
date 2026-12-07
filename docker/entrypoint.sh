#!/bin/sh
# DVT container entrypoint (SPEC §13.1): apply migrations, then start the Next.js standalone server.
set -eu

if [ "${DVT_SKIP_MIGRATIONS:-false}" = "true" ] || [ "${DVT_SKIP_MIGRATIONS:-}" = "1" ]; then
  echo "dvt: DVT_SKIP_MIGRATIONS set, not running prisma migrate deploy"
else
  echo "dvt: applying database migrations"
  # The Prisma CLI lives in /opt/prisma-cli (with prisma/ and prisma.config.ts) so it resolves its own deps.
  # Prisma takes an advisory lock, so several tasks starting together are safe.
  (cd /opt/prisma-cli && node node_modules/prisma/build/index.js migrate deploy)
fi

exec node /app/server.js
