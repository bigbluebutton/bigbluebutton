#!/bin/bash -ex
TARGET=$(basename "$(pwd)")
PACKAGE=$(echo "$TARGET" | cut -d_ -f1)
VERSION=$(echo "$TARGET" | cut -d_ -f2)
DISTRO=$(echo "$TARGET" | cut -d_ -f3)
rm -rf staging
mkdir -p staging/usr/share/bbb-file-upload/config staging/usr/share/bigbluebutton/nginx staging/usr/lib/systemd/system staging/etc/nginx/conf.d
cp bbb-file-upload.nginx staging/usr/share/bigbluebutton/nginx
# The upstream is http-level, so it cannot live in the location file. Not a conffile (--deb-no-default-config-files).
cp bbb-file-upload-upstream.conf staging/etc/nginx/conf.d
npm ci --no-progress
npm run build
npm prune --omit=dev
cp -r dist node_modules package.json package-lock.json staging/usr/share/bbb-file-upload
cp config/default.yml staging/usr/share/bbb-file-upload/config
cp bbb-file-upload.service staging/usr/lib/systemd/system
. "./opts-$DISTRO.sh"
fpm -s dir -C staging -n "$PACKAGE" --version "$VERSION" --epoch "$EPOCH" \
  --after-install after-install.sh --before-remove before-remove.sh --after-remove after-remove.sh \
  --description "BigBlueButton File Upload Service" $OPTS -d 'nodejs (>= 24)' -d 'nodejs (<< 25)'
