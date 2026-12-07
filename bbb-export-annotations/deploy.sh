#!/usr/bin/env bash
cd "$(dirname "$0")"

for var in "$@"
do
    if [[ $var == --reset ]] ; then
    	echo "Performing a full reset..."
      rm -rf node_modules
    fi
done

if [ ! -d ./node_modules ] || ! npm ls --depth=0 >/dev/null 2>&1; then
    echo "Running npm install..."
	npm install --production
fi

sudo cp -r ./* /usr/local/bigbluebutton/bbb-export-annotations
# The Excalidraw fonts CairoSVG writes text with, as the package installs them
sudo mkdir -p /usr/local/share/fonts/excalidraw
sudo cp lib/excalidraw-svg/fonts/*/*.woff2 /usr/local/share/fonts/excalidraw/
sudo fc-cache -f
# The unit of this checkout: it sets NODE_CONFIG_DIR, without which the override in
# /etc/bigbluebutton/bbb-export-annotations/ is not read
sudo cp ../build/packages-template/bbb-export-annotations/bbb-export-annotations.service /usr/lib/systemd/system/
sudo systemctl daemon-reload
sudo systemctl restart bbb-export-annotations
echo ''
echo ''
echo '----------------'
echo 'bbb-export-annotations updated'
