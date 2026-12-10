#!/bin/bash -ex

TARGET=`basename $(pwd)`


PACKAGE=$(echo $TARGET | cut -d'_' -f1)
VERSION=$(echo $TARGET | cut -d'_' -f2)
DISTRO=$(echo $TARGET | cut -d'_' -f3)
TAG=$(echo $TARGET | cut -d'_' -f4)

#
# Harden static asset path resolution in Minify.js (upstream fix, back-ported).
patch -p1 -F0 --forward -i fix-etherpad-static-serving.patch

#
# Back-ports for the Etherpad version packaged here. The corresponding upstream changes are only
# in the 3.3.x line, which needs Node.js 24 and pnpm.
#
# Accept only well-formed list/start line attribute values when rendering pad lines, quote the
# ordered list start number, and only emit plain element names for formatting tags.
patch -p1 -F0 --forward -i fix-etherpad-list-attributes.patch
#
# Bound the size and log formatting of client error reports.
patch -p1 -F0 --forward -i fix-etherpad-client-report-limits.patch
#
# Bind each pad connection to the pad of its first CLIENT_READY message and apply queued changes
# only to the pad they were queued for.
patch -p1 -F0 --forward -i fix-etherpad-connection-pad-binding.patch
#
# Normalize author display names received from clients (type, surrounding whitespace, length).
patch -p1 -F0 --forward -i fix-etherpad-author-name-length.patch
#
# The timeslider "Return to pad" button only follows the referrer when it is the same pad page.
patch -p1 -F0 --forward -i fix-etherpad-timeslider-return-url.patch
#
# Bound the connection diagnostic report like the error report and pass errors while reading it
# to the error handler.
patch -p1 -F0 --forward -i fix-etherpad-diagnostic-report-errors.patch
patch -p1 -F0 --forward -i fix-etherpad-discard-client-report-files.patch

#
# Clean up directories
rm -rf staging

#
# package

set +e

# as of March 12, 2022, circa BigBlueButton 2.5-alpha4, we set npm by default to 8.5.0
# however, it seems bbb-etherpad has troubles building with npm as high.
# Setting npm to 6.14.11 which was used successfully for building in BigBlueButton 2.4.x
npm -v
npm i -g npm@6.14.11
npm -v

ls -l node_modules/
ls -l node_modules/ep_etherpad-lite
ls -l src/
# rm -f node_modules/ep_etherpad-lite/package.json # Was preventing npm ci running, see https://github.com/ether/etherpad-lite/issues/4962#issuecomment-916642078
bin/installDeps.sh
set -e

rm -rf ep_pad_ttl
git clone https://github.com/mconf/ep_pad_ttl.git
npm pack ./ep_pad_ttl
npm install ./ep_pad_ttl-*.tgz

rm -rf bbb-etherpad-plugin
git clone https://github.com/alangecker/bbb-etherpad-plugin.git
npm pack ./bbb-etherpad-plugin
npm install ./ep_bigbluebutton_patches-*.tgz

rm -rf ep_redis_publisher
git clone https://github.com/mconf/ep_redis_publisher.git
npm pack ./ep_redis_publisher
npm install ./ep_redis_publisher-*.tgz

rm -rf ep_cursortrace
git clone --branch v3.1.20-2 --depth 1 https://github.com/mconf/ep_cursortrace.git
npm pack ./ep_cursortrace
npm install ./ep_cursortrace-*.tgz

npm install ep_disable_chat
npm install --no-save --legacy-peer-deps ep_auth_session

mkdir -p staging/usr/share/etherpad-lite

cp -r CHANGELOG.md CONTRIBUTING.md LICENSE README.md bin doc src tests var node_modules staging/usr/share/etherpad-lite

cp settings.json staging/usr/share/etherpad-lite
git clone https://github.com/alangecker/bbb-etherpad-skin.git staging/usr/share/etherpad-lite/src/static/skins/bigbluebutton
chmod -R a+rX staging/usr/share/etherpad-lite

mkdir -p staging/usr/lib/systemd/system
cp etherpad.service staging/usr/lib/systemd/system

mkdir -p staging/usr/share/bigbluebutton/nginx
cp notes.nginx staging/usr/share/bigbluebutton/nginx

rm -rf staging/usr/share/etherpad-lite/src/static/skins/bigbluebutton/.git

##

. ./opts-$DISTRO.sh

#
# Build RPM package
fpm -s dir -C ./staging -n $PACKAGE \
    --version $VERSION --epoch $EPOCH \
    --before-install before-install.sh \
    --after-install after-install.sh \
    --before-remove before-remove.sh \
    --after-remove after-remove.sh \
    --description "The EtherPad Lite components for BigBlueButton" \
    $DIRECTORIES \
    $OPTS \
    -d 'nodejs (>= 18)' -d 'nodejs (<< 23)'

