#!/usr/bin/env bash
# Produce dist/ (minified + Safari 14/15 unminified twin) for packaging, Docker, or deploy.
# Callers own `npm ci`. Set CLIENT_BUILD to stamp settings.yml and index.html (via Vite).
set -euo pipefail

cd "$(dirname "$0")"

sed_inplace() {
  local expr=$1
  shift
  if sed --version >/dev/null 2>&1; then
    sed -i "$expr" "$@"
  else
    sed -i '' "$expr" "$@"
  fi
}

rm -rf dist

if [ -n "${CLIENT_BUILD:-}" ] && [ -f private/config/settings.yml ]; then
  sed_inplace "s/HTML5_CLIENT_VERSION/${CLIENT_BUILD}/g" private/config/settings.yml
fi

# Safari twin first; build-dual keeps emptyOutDir false so it survives and links it.
npm run build-safari
# Unused: index.html links the default pass's stylesheet, which contains this one
rm -f dist/assets/style-*.css
npm run build-dual
