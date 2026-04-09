#!/usr/bin/env bash
# setup.sh — download DuckDB binary files and prepare the demo site
#
# Run from the project root:
#   node build.mjs   # build the library first
#   bash setup.sh    # then run this
#   python3 -m http.server 8000 --directory docs
#
# WHY download both mvp AND eh bundles?
#   DuckDB-WASM has two bundles:
#     mvp — broad browser compatibility, no WASM exceptions
#     eh  — exception-handling, faster on Chrome/Firefox/Safari 2020+
#
#   The library calls DuckDB's selectBundle() at runtime to pick the right one
#   for the user's browser. If only mvp files are present but the browser
#   selects eh (which Chrome/Firefox do), you get "_setThrew is not defined"
#   because the eh JS wrapper calls a function that only exists in eh.wasm.
#
#   Downloading both bundles ensures the correct file is always available.
#
# WHY a pinned version?
#   The `latest` npm tag for @duckdb/duckdb-wasm sometimes points to a dev build.
#   All three components (main JS, worker, WASM) must come from the same exact
#   release or the WASM ABI breaks. DUCKDB_VERSION here must match src/index.js.
#
# TO UPGRADE duckdb-wasm:
#   1. Change DUCKDB_VERSION below
#   2. Change DUCKDB_VERSION in src/index.js to match
#   3. Run: node build.mjs && bash setup.sh --force

set -euo pipefail

DUCKDB_VERSION="1.29.0"   # ← must match DUCKDB_VERSION in src/index.js
LIBDIR="docs/libs/duckdb"
BASE="https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@${DUCKDB_VERSION}/dist"
FORCE="${1:-}"

echo "=== stratum-duckdb setup (duckdb-wasm v${DUCKDB_VERSION}) ==="
echo ""

mkdir -p "$LIBDIR"

# Warn if src/index.js version doesn't match
if ! grep -q "const DUCKDB_VERSION = '${DUCKDB_VERSION}'" src/index.js 2>/dev/null; then
  echo "WARNING: DUCKDB_VERSION in src/index.js does not match this script (${DUCKDB_VERSION})."
  echo "         Update src/index.js and run: node build.mjs"
  echo ""
fi

# ── Download all four binary files (both mvp and eh bundles) ─────────────────
FILES=(
  "duckdb-browser-mvp.worker.js"
  "duckdb-mvp.wasm"
  "duckdb-browser-eh.worker.js"
  "duckdb-eh.wasm"
)

for FILE in "${FILES[@]}"; do
  DEST="$LIBDIR/$FILE"
  if [ -f "$DEST" ] && [ "$FORCE" != "--force" ]; then
    echo "✓  $FILE already present ($(wc -c < "$DEST" | tr -d ' ') bytes)"
  else
    echo "↓  Downloading $FILE …"
    curl -sSfL --retry 3 "$BASE/$FILE" -o "$DEST"
    echo "✓  $FILE ($(wc -c < "$DEST" | tr -d ' ') bytes)"
  fi
done

# ── Copy built library ────────────────────────────────────────────────────────
echo ""
if [ ! -f "dist/stratum-duckdb.esm.js" ]; then
  echo "ERROR: dist/stratum-duckdb.esm.js not found. Run: node build.mjs"
  exit 1
fi
cp dist/stratum-duckdb.esm.js "$LIBDIR/stratum-duckdb.esm.js"
echo "✓  stratum-duckdb.esm.js copied"

echo ""
echo "=== Files in $LIBDIR/ ==="
ls -lh "$LIBDIR/"
echo ""
echo "Tip: run with --force to re-download all files: bash setup.sh --force"
echo ""
echo "=== Ready ==="
echo "    python3 -m http.server 8000 --directory docs"
echo "    open http://localhost:8000"
