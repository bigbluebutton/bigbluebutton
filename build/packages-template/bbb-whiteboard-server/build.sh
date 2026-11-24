#!/bin/bash -ex

# bbb-whiteboard-server: the Go whiteboard server (source bbb-whiteboard-server2/, see
# build/package-names.inc.sh), one static binary. The package, the unit, the listener
# (127.0.0.1:8788), the nginx location (/whiteboard/ws), the override file
# (/etc/bigbluebutton/bbb-whiteboard-server.yml) and the database (bbb_whiteboard) are the ones the
# Node server had, so export, recording, bbb-conf and the client need no change.

TARGET=$(basename "$(pwd)")

PACKAGE=$(echo $TARGET | cut -d'_' -f1)
VERSION=$(echo $TARGET | cut -d'_' -f2)
DISTRO=$(echo $TARGET | cut -d'_' -f3)
TAG=$(echo $TARGET | cut -d'_' -f4)

#
# Clean up directories
rm -rf staging

#
# package

# Create directory for fpm to process
DIRS="/usr/share/bbb-whiteboard-server /usr/share/bigbluebutton/nginx /usr/lib/systemd/system"
for dir in $DIRS; do
  mkdir -p staging$dir
  DIRECTORIES="$DIRECTORIES --directories $dir"
done

# Set nginx location
cp bbb-whiteboard-server.nginx staging/usr/share/bigbluebutton/nginx

# The binary. CI builds it on the runner with the Go of go.mod (actions/setup-go) into prebuilt/ of
# this template; without it (a local build) the Go toolchain of the build image builds it here, and
# with GOTOOLCHAIN=auto (Go's default) it fetches the go.mod version when its own is older.
BIN=staging/usr/share/bbb-whiteboard-server/bbb-whiteboard-server
if [ -x prebuilt/bbb-whiteboard-server ]; then
  echo "Using the binary built by CI"
  cp prebuilt/bbb-whiteboard-server "$BIN"
else
  go version
  CGO_ENABLED=0 go build -trimpath -ldflags "-s -w" -o "$BIN" ./cmd/bbb-whiteboard-server2
fi
chmod 755 "$BIN"
# The embedded defaults, for reference only: the server reads its own copy, settings go in
# /etc/bigbluebutton/bbb-whiteboard-server.yml.
cp internal/config/default.yml staging/usr/share/bbb-whiteboard-server/default.yml
chmod 644 staging/usr/share/bbb-whiteboard-server/default.yml

# Setup service
cp bbb-whiteboard-server.service staging/usr/lib/systemd/system

. ./opts-$DISTRO.sh

#
# Build package
fpm -s dir -C ./staging -n $PACKAGE \
    --version $VERSION --epoch $EPOCH \
    --after-install after-install.sh \
    --before-install before-install.sh \
    --before-remove before-remove.sh \
    --after-remove after-remove.sh \
    --description "BigBlueButton Whiteboard Server (Excalidraw element sync, Go)" \
    $DIRECTORIES \
    $OPTS
