#!/usr/bin/env bash
# Produce dist/ (minified + Safari 14/15 unminified twin) for packaging, Docker, or deploy.
# Callers own `npm ci`. Set CLIENT_BUILD to stamp settings.yml and index.html (default: build time).
set -euo pipefail

cd "$(dirname "$0")"

rm -rf dist

# Safari twin first; build-dual keeps emptyOutDir false so it survives and links it.
npm run build-safari
# Unused: index.html links the default pass's stylesheet, which contains this one
rm -f dist/assets/style-*.css
npm run build-dual
