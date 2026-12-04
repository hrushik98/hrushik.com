#!/usr/bin/env bash
# Upload the optimized images to the `hopecore` R2 bucket, in parallel.
# Requires an authenticated wrangler session and a built hopecore-optimized/.
set -euo pipefail

cd "$(dirname "$0")/.."

if [ ! -d hopecore-optimized ]; then
  echo "hopecore-optimized/ is missing — run: npm run hopecore:build" >&2
  exit 1
fi

find hopecore-optimized -type f -name '*.webp' -print0 |
  xargs -0 -P 6 -I {} sh -c '
    file="$1"
    key="$(basename "$file")"
    npx --yes wrangler r2 object put "hopecore/$key" \
      --file "$file" \
      --content-type image/webp \
      --cache-control "public, max-age=31536000, immutable" \
      --remote >/dev/null
    echo "uploaded $key"
  ' _ {}

echo "done. check https://hopecore.phanihrushik-10.workers.dev/img/<name>.webp"
