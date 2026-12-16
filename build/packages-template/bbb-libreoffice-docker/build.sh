#!/bin/bash -ex

TARGET=`basename $(pwd)`


PACKAGE=$(echo $TARGET | cut -d'_' -f1)
VERSION=$(echo $TARGET | cut -d'_' -f2)
DISTRO=$(echo $TARGET | cut -d'_' -f3)

DIRS="/usr/share/bbb-libreoffice /usr/share/bbb-libreoffice-conversion"
for dir in $DIRS; do
  mkdir -p staging$dir
  DIRECTORIES="$DIRECTORIES --directories $dir"
done

##

if [ $DISTRO != "amzn2" ]; then 
  mkdir -p staging/etc/sudoers.d
  cp assets/zzz-bbb-docker-libreoffice  staging/etc/sudoers.d/zzz-bbb-docker-libreoffice
fi

cp assets/convert-local.sh  staging/usr/share/bbb-libreoffice-conversion/convert-cool.sh
cp assets/convert-local.sh  staging/usr/share/bbb-libreoffice-conversion/convert-local.sh
cp assets/convert-remote.sh staging/usr/share/bbb-libreoffice-conversion/convert-remote.sh
cp assets/expand_pptx_animations.py staging/usr/share/bbb-libreoffice-conversion/expand_pptx_animations.py

chmod +x staging/usr/share/bbb-libreoffice-conversion/convert-cool.sh
chmod +x staging/usr/share/bbb-libreoffice-conversion/convert-local.sh
chmod +x staging/usr/share/bbb-libreoffice-conversion/convert-remote.sh


cp -r docker staging/usr/share/bbb-libreoffice

# Mounted read-only into the LibreOffice container by convert-local.sh to save speaker notes
mkdir -p staging/usr/share/bbb-libreoffice/speaker-notes
install -m 0644 speaker-notes/speaker-notes.py speaker-notes/convert-with-speaker-notes.sh staging/usr/share/bbb-libreoffice/speaker-notes/

##

. ./opts-$DISTRO.sh

fpm -s dir -C ./staging -n $PACKAGE \
    --version $VERSION --epoch $EPOCH \
    --after-install after-install.sh        \
    --before-remove before-remove.sh        \
    --after-remove after-remove.sh          \
    --description "BigBlueButton setup for LibreOffice running in docker" \
    $DIRECTORIES \
    $OPTS
