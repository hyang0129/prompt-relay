#!/bin/sh
set -eu
cd "$(dirname "$0")"
for tool in git node npm curl; do
  command -v "$tool" >/dev/null || { echo "Install $tool first." >&2; exit 1; }
done
node -e 'const [major,minor]=process.versions.node.split(".").map(Number); if(major<24||(major===24&&minor<14)){console.error("Use Node 24.14+ or 26"); process.exit(1)}'
npm ci --no-audit --no-fund
npm run check
if [ "$#" = 0 ]; then
  echo "Local checks passed. For a hosted relay use npm run setup after authenticating Wrangler."
elif [ "$1" = "--deploy" ]; then
  shift
  node bin/relay.js setup "$@"
else
  echo "Usage: ./bootstrap.sh [--deploy [--replace https://...workers.dev]]" >&2
  exit 1
fi
