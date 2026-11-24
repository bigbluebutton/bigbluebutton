#!/usr/bin/env bash
# Builds the static binary of the Go whiteboard server into ./dist (or $OUT), named $NAME
# (bbb-whiteboard-server2 by default):
#   ./build-binary.sh
#   OUT=/opt/x NAME=bbb-whiteboard-server ./build-binary.sh
# The debian package bbb-whiteboard-server (build/packages-template/bbb-whiteboard-server, with its
# unit and nginx location) ships this binary as /usr/share/bbb-whiteboard-server/bbb-whiteboard-server;
# CI builds it with this script. Not named build.sh: build/setup.sh copies this folder over the
# package template, whose build.sh it would replace.
set -euo pipefail

cd "$(dirname "$0")"
OUT=${OUT:-dist}
NAME=${NAME:-bbb-whiteboard-server2}

mkdir -p "$OUT"
go version
CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o "$OUT/$NAME" ./cmd/bbb-whiteboard-server2
echo "built $OUT/$NAME"
