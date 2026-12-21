#!/bin/sh
# Bundle website/soroban.js (+ @stellar/stellar-sdk + @stellar/freighter-api)
# into website/soroban.bundle.js with esbuild — the page then loads only
# local code, no esm.sh CDN at runtime. Run after any edit to soroban.js,
# then commit the rebuilt bundle.
#
# Usage: sh website/build-bundle.sh
# Requires: node + npm (packages install once into /tmp/guarded-bundle-build).
set -e
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
BUILD_DIR="${GUARDED_BUNDLE_DIR:-/tmp/guarded-bundle-build}"
mkdir -p "$BUILD_DIR"
cd "$BUILD_DIR"
if [ ! -d node_modules/@stellar/stellar-sdk ] || [ ! -d node_modules/@stellar/freighter-api ]; then
  npm install @stellar/stellar-sdk@17.5.0 @stellar/freighter-api@6.0.2 esbuild@0.28.2 --no-audit --no-fund
fi
cp "$ROOT/website/soroban.js" ./soroban.js
./node_modules/.bin/esbuild soroban.js --bundle --minify --format=esm \
  --outfile="$ROOT/website/soroban.bundle.js" \
  --banner:js="/* Guarded Wallet signing bundle — built from website/soroban.js; no CDN at runtime. */"
if grep -q "esm.sh" "$ROOT/website/soroban.bundle.js"; then
  echo "ERROR: bundle still references esm.sh" >&2
  exit 1
fi
echo "bundled -> website/soroban.bundle.js ($(wc -c < "$ROOT/website/soroban.bundle.js") bytes, no esm.sh)"
