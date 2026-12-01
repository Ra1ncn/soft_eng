#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$PWD/.quiz-tools/node_modules/.bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
export npm_config_cache="$PWD/.quiz-tools/npm-cache"
if ! command -v node >/dev/null || [ "$(node -p 'process.versions.node')" != "26.13.0" ]; then
  if ! command -v npm >/dev/null; then
    echo "Install Node.js with npm, then reopen this launcher." >&2
    exit 1
  fi
  npm install --prefix .quiz-tools --no-save --no-fund --no-audit node@26.13.0
  hash -r
fi
if [ ! -x node_modules/.bin/prisma ] || [ ! -d node_modules/embedded-postgres ]; then
  npm ci --no-audit --no-fund
fi
exec node scripts/local-mac.mjs "$@"
