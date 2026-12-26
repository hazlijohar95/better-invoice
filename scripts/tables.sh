#!/bin/sh
# Makes the tables in the empty database that .env names. It's all one transaction, so a database that
# has them already is left as it was.
set -eu
cd "$(dirname "$0")/.."

url=$(env -u DATABASE_URL node --env-file=.env -p 'process.env.DATABASE_URL ?? ""')
[ -n "$url" ] || { echo "Set DATABASE_URL in .env first." >&2; exit 1; }
cat migrations/*.sql | psql "$url" -v ON_ERROR_STOP=1 -q -1 -f -
