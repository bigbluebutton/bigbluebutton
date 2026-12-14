#!/bin/bash -ex

TARGET=`basename $(pwd)`


PACKAGE=$(echo $TARGET | cut -d'_' -f1)
VERSION=$(echo $TARGET | cut -d'_' -f2)
DISTRO=$(echo $TARGET | cut -d'_' -f3)
TAG=$(echo $TARGET | cut -d'_' -f4)
BUILD=$1

#
# Clean up directories
rm -rf staging

#
# package

# Create directories for fpm to process
DIRS="/usr/bin /etc/default /usr/share/bbb-graphql-server /lib/systemd/system"
for dir in $DIRS; do
  mkdir -p staging$dir
done

# The Hasura engine and CLI come from hasura-graphql-engine.placeholder.sh (run by
# build/get_external_dependencies.sh), which pins the BigBlueButton fork's release
# and checks every file against its SHA256SUMS. The package build only copies them.
HASURA_DIR=hasura-graphql-engine
HASURA_RELEASE=$(cat "$HASURA_DIR/RELEASE")
ARCH=$(dpkg --print-architecture)
install -m 0755 "$HASURA_DIR/hasura-graphql-engine-$DISTRO-$ARCH" staging/usr/bin/hasura-graphql-engine
install -m 0755 "$HASURA_DIR/hasura-cli-linux-$ARCH" staging/usr/bin/hasura
staging/usr/bin/hasura version --skip-update-check

cp -r hasura-config.env staging/etc/default/bbb-graphql-server
cp -r bbb-graphql-server/bbb_schema.sql bbb-graphql-server/metadata bbb-graphql-server/config.yaml staging/usr/share/bbb-graphql-server
chmod -R a+rX staging/usr/share/bbb-graphql-server

# Machine-readable copyright file (DEP-5) at the path dpkg expects, and the license file
# the fork's release publishes for the engine and the CLI, installed unedited: the copyright
# file points to it. The license file is not under /usr/share/doc, which minimized Ubuntu
# systems (container images among them) drop on install, except the copyright files.
install -Dm0644 copyright staging/usr/share/doc/bbb-graphql-server/copyright
install -Dm0644 "$HASURA_DIR/hasura-licenses.txt" staging/usr/share/bbb-graphql-server/hasura-licenses.txt

#Copy BBB configs for Postgres
POSTGRES_MAJOR_VERSION=16
mkdir -p staging/etc/postgresql/$POSTGRES_MAJOR_VERSION/main/conf.d
cp bbb-pg.conf staging/etc/postgresql/$POSTGRES_MAJOR_VERSION/main/conf.d
chmod 644 staging/etc/postgresql/$POSTGRES_MAJOR_VERSION/main/conf.d/bbb-pg.conf

cp bbb-graphql-server.service staging/lib/systemd/system/bbb-graphql-server.service
cp bbb-graphql-server@.service staging/lib/systemd/system/bbb-graphql-server@.service


. ./opts-$DISTRO.sh

#
# Build package
fpm -s dir -C ./staging -n $PACKAGE \
    --version $VERSION --epoch $EPOCH \
    --after-install after-install.sh \
    --after-remove after-remove.sh \
    --before-remove before-remove.sh \
    --description "GraphQL server component for BigBlueButton. Contains a modified build of the Apache-2.0 licensed Hasura GraphQL Engine community edition, release $HASURA_RELEASE of the BigBlueButton fork (see /usr/share/doc/bbb-graphql-server/copyright)." \
    $DIRECTORIES \
    $OPTS
