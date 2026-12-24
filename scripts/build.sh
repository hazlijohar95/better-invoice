#!/bin/sh
# Builds the browser app, the API and the pages. `cf dev` and `cf deploy` take it from there.
# BASE_URL is the site's address, for the links that search engines and social networks read.
# The wasm target needs a wasm linker: rustup's rust-lld, or wasm-ld from LLVM (brew install lld).
set -eu
cd "$(dirname "$0")/.."

if [ -z "${BLOOD_WASM_LD:-}" ] && ! command -v wasm-ld >/dev/null; then
    BLOOD_WASM_LD=$(find "$(rustc --print sysroot 2>/dev/null || echo /nonexistent)" -path '*gcc-ld/wasm-ld' 2>/dev/null | head -1)
    [ -n "$BLOOD_WASM_LD" ] || { echo "No wasm-ld found. Install lld, or set BLOOD_WASM_LD." >&2; exit 1; }
    export BLOOD_WASM_LD
fi

# The builds share a cache, so they run one after the other.
# Visitors download the first two, so they are built for size. The liquid is built for speed.
blood build web --cdylib --release --opt s --target wasm32-unknown-unknown -o public/app/app.wasm
blood build bill --cdylib --release --opt s --target wasm32-unknown-unknown -o public/app/bill.wasm
blood build liquid --cdylib --release --target wasm32-unknown-unknown -o public/app/liquid.wasm
blood build edge --cdylib --release --target wasm32-unknown-unknown -o worker/api.wasm
blood run site.main
