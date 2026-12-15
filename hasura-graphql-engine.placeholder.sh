#!/bin/sh
# Downloads the Hasura GraphQL Engine and CLI that bbb-graphql-server ships, built from source by the
# BigBlueButton fork (https://github.com/bigbluebutton/hasura-graphql-engine), with the license file
# of both and Hasura's migration entrypoint, into ./hasura-graphql-engine. Every file is checked
# against the release's SHA256SUMS, itself checked against the hash below.
# Usage: hasura-graphql-engine.placeholder.sh [amd64|arm64] (default amd64, as the package build runs it)
# To bump: set TAG and SHA256SUMS_SHA256 (the sha256 of the new release's SHA256SUMS asset).
set -ex
TAG=v2.50.7-bbb.6
SHA256SUMS_SHA256=a523799d14145a6071cb87f212c28bcf523e1a757587252db414bfc5a908d522

ARCH="${1:-amd64}"
case "$ARCH" in
  amd64|arm64) ;;
  *) echo "Unsupported architecture: $ARCH" >&2; exit 1 ;;
esac

RELEASE_URL="https://github.com/bigbluebutton/hasura-graphql-engine/releases/download/${TAG}"
EXECUTABLES="hasura-graphql-engine-noble-$ARCH hasura-cli-linux-$ARCH docker-entrypoint.sh"
FILES="$EXECUTABLES hasura-licenses.txt"

# The output folder appears only once every check passed: build/get_external_dependencies.sh does
# not see a placeholder's exit code, only whether its folder exists.
OUT="$PWD/hasura-graphql-engine"
TMP="$OUT.tmp"
rm -rf "$OUT" "$TMP"
trap 'rm -rf "$TMP"' EXIT
mkdir "$TMP"
cd "$TMP"

fetch() {
  curl -fsSL --retry 5 --retry-delay 10 --retry-all-errors -o "$1" "$2"
}

fetch SHA256SUMS "$RELEASE_URL/SHA256SUMS"
echo "$SHA256SUMS_SHA256  SHA256SUMS" | sha256sum -c -

for file in $FILES; do
  fetch "$file" "$RELEASE_URL/$file"
done
for file in $FILES; do
  grep -E "^[0-9a-f]{64}  $file\$" SHA256SUMS
done > SHA256SUMS.used
test "$(wc -l < SHA256SUMS.used)" -eq "$(set -- $FILES; echo $#)"
sha256sum -c SHA256SUMS.used

chmod 0755 $EXECUTABLES
chmod 0644 hasura-licenses.txt
echo "$TAG" > RELEASE
rm SHA256SUMS.used

cd ..
mv "$TMP" "$OUT"
