#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")"
export PATH="$PWD/.quiz-tools/node_modules/.bin:/opt/homebrew/bin:/usr/local/bin:$PATH"
if [ ! -d node_modules/embedded-postgres ]; then
  echo "Quiz Studio has not been set up in this folder."
  exit 0
fi
exec node scripts/local-mac.mjs --stop
