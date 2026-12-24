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

# pdf.js shows PDFs in the vault. It's fetched only once there's one to show.
rm -rf public/app/pdf
mkdir -p public/app/pdf
cp node_modules/pdfjs-dist/build/pdf.min.mjs node_modules/pdfjs-dist/build/pdf.worker.min.mjs node_modules/pdfjs-dist/LICENSE public/app/pdf/
for part in cmaps standard_fonts wasm iccs; do cp -R "node_modules/pdfjs-dist/$part" public/app/pdf/; done

# Extend's viewers for Office files, fetched the same way.
node_modules/.bin/vite build --config office/vite.config.ts --logLevel warn
extend=node_modules/@extend-ai
mkdir -p public/app/office/licenses
cp "$extend/react-pptx/LICENSE" "$extend/react-pptx/THIRD_PARTY_NOTICES.md" "$extend"/react-pptx/THIRD_PARTY_LICENSES/* "$extend/react-docx/dist/Office-Font-Licenses.txt" public/app/office/licenses/

# The builds share a cache, so they run one after the other.
# Visitors download the first two, so they are built for size. The liquid is built for speed.
blood build web --cdylib --release --opt s --target wasm32-unknown-unknown -o public/app/app.wasm
blood build bill --cdylib --release --opt s --target wasm32-unknown-unknown -o public/app/bill.wasm
blood build liquid --cdylib --release --target wasm32-unknown-unknown -o public/app/liquid.wasm
blood build edge --cdylib --release --target wasm32-unknown-unknown -o worker/api.wasm
blood run site.main
