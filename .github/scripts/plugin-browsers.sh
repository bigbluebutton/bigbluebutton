#!/usr/bin/env bash
# Knows which browsers the plugin tests use. Their suites are the one of the plugins SDK, at the
# version bigbluebutton-html5 uses, and the ones of the official plugins in ci-tested-plugins.json.
# Each suite pins a version of Playwright in its package-lock.json, and with it a browser.
#
# Run by .github/workflows/automated-tests.yml.
#   vars     prints, for $GITHUB_ENV and without using the network:
#              SDK_URL              the archive of the SDK
#              PLUGIN_BROWSERS_KEY  changes with the version of the SDK, the list of plugins and
#                                   their refs
#   install  installs in ~/.cache/ms-playwright-plugins the browsers that are not there yet
# Inputs (env): PLUGIN_SDK_REPOSITORY (owner/name, optional: lets a fork use its own SDK copy).
set -euo pipefail
shopt -s inherit_errexit
cd "$(dirname "$0")/../.."

sdk_url() {
  local dependency version
  dependency=$(jq -er '.dependencies["bigbluebutton-html-plugin-sdk"]' bigbluebutton-html5/package.json)
  if [[ "$dependency" == *codeload.github.com* ]]; then
    echo "$dependency"
  else
    version=$(jq -er '.packages["node_modules/bigbluebutton-html-plugin-sdk"].version' bigbluebutton-html5/package-lock.json)
    echo "https://github.com/${PLUGIN_SDK_REPOSITORY:-bigbluebutton/bigbluebutton-html-plugin-sdk}/archive/refs/tags/v${version}.tar.gz"
  fi
}

# The archives of the suites, one per line.
suites() {
  sdk_url
  jq -r '.[] | "https://github.com/\(.repo)/archive/\(.ref).tar.gz"' .github/ci-tested-plugins.json
}

# Reads only the package-lock.json of the archive, so no suite has to be installed.
playwright_version() {
  curl -fsSL --retry 3 "$1" \
    | tar -xzO --wildcards --no-wildcards-match-slash '*/package-lock.json' \
    | jq -er '.packages["node_modules/playwright-core"].version'
}

case "${1:-}" in
  vars)
    url=$(sdk_url)
    key=$(suites | sha256sum | cut -d ' ' -f 1)
    echo "SDK_URL=$url"
    echo "PLUGIN_BROWSERS_KEY=$key"
    ;;
  install)
    export PLAYWRIGHT_BROWSERS_PATH="$HOME/.cache/ms-playwright-plugins"
    # Without this, each version of Playwright may remove the browsers of the others.
    export PLAYWRIGHT_SKIP_BROWSER_GC=1
    urls=$(suites)
    for url in $urls; do
      echo "Reading the version of Playwright in $url"
      version=$(playwright_version "$url")
      echo "Installing the browser of Playwright $version, if it is not there yet"
      npx --yes "playwright@$version" install chromium
    done
    ;;
  *)
    echo "usage: $0 vars|install" >&2
    exit 2
    ;;
esac
