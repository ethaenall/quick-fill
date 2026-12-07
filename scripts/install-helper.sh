#!/bin/zsh
set -euo pipefail
cd "$(dirname "$0")/.."
exec "${QUICKFILL_NODE:-node}" scripts/setup.mjs --helper-only
