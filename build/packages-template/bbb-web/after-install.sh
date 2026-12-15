#!/bin/bash -e

BBB_WEB_ETC_CONFIG=/etc/bigbluebutton/bbb-web.properties
# SHA-256 of the retired default secret that BootStrap.groovy refuses
RETIRED_SECRET_SHA256=f85c8c2934b5a89cea99f26c887ecef1216d900e8652bba4ac9a7982d68ec96a

escape_quotes() {
    cat <<EOF | sed -e "s/'/\\\\'/g"
$1
EOF
}

bbb_new_properties() {
	#
	# Setup bigbluebutton.properties for bbb-web
	#
 sed -i "s/bigbluebutton.web.serverURL=http:\/\/.*/bigbluebutton.web.serverURL=https:\/\/$IP/g" \
         $SERVLET_DIR/WEB-INF/classes/bigbluebutton.properties

 sed -i "s/screenshareRtmpServer=.*/screenshareRtmpServer=$IP/g" \
         $SERVLET_DIR/WEB-INF/classes/bigbluebutton.properties
}

# The value of key $1 in /etc/bigbluebutton/bbb-web.properties, as bbb-web reads it: the last
# line of the key wins, and the key is separated from its value by "=", ":" or whitespace (a key
# alone has an empty value). Trailing whitespace is dropped.
etc_property_value() {
  sed -nE "s/^[[:space:]]*$1([[:space:]]*[=:]|[[:space:]]|$)[[:space:]]*//p" "$BBB_WEB_ETC_CONFIG" \
    | tail -n 1 | sed -e 's/[[:space:]]*$//'
}

# A value bbb-web can use as a secret: not empty and not the placeholder $2.
# ${...} references, e.g. ${BBB_API_SECRET} resolved from bbb-web.env, are kept.
is_usable_secret() {
  [ -n "$1" ] && [ "$1" != "$2" ]
}

bbb_ensure_secrets() {
  #
  # The API secret lives in /etc/bigbluebutton/bbb-web.properties, which no
  # package ships, so upgrades keep it. It is generated only when it has no
  # usable value there (no key, an empty value, the CHANGE_ME placeholder or
  # the retired default secret); a usable one, including one set by hand or a
  # ${...} reference to an environment variable, is never changed.
  # The packaged bigbluebutton.properties keeps its CHANGE_ME placeholder.
  #
  mkdir -p /etc/bigbluebutton
  # The file may be a symbolic link (configuration management): the edits below follow it and
  # write to its target. A link whose target is missing is left alone instead of failing here.
  if [ -L "$BBB_WEB_ETC_CONFIG" ] && [ ! -e "$BBB_WEB_ETC_CONFIG" ]; then
    echo "Warning: $BBB_WEB_ETC_CONFIG is a symbolic link to a missing file; not writing securitySalt" >&2
    return 0
  fi
  if [ ! -e "$BBB_WEB_ETC_CONFIG" ]; then
    touch "$BBB_WEB_ETC_CONFIG"
    chmod 0644 "$BBB_WEB_ETC_CONFIG"
  fi
  # A directory, or a link to /dev/null or another non-regular file, is left alone as well
  if [ ! -f "$BBB_WEB_ETC_CONFIG" ]; then
    echo "Warning: $BBB_WEB_ETC_CONFIG is not a regular file; not writing securitySalt" >&2
    return 0
  fi

  for entry in securitySalt:CHANGE_ME_API_SECRET; do
    key=${entry%%:*}
    placeholder=${entry#*:}
    value=$(etc_property_value "$key")
    # bbb-web refuses the retired default secret as well; the preinst never copies it either
    if is_usable_secret "$value" "$placeholder" \
        && [ "$(printf '%s' "$value" | sha256sum | cut -d ' ' -f 1)" != "$RETIRED_SECRET_SHA256" ]; then
      continue
    fi
    # Drop the lines of the key (the last one, which bbb-web reads, is unusable), so the file
    # keeps a single one. Only when there is one: sed -i rewrites the file as a new inode.
    if grep -qE "^[[:space:]]*${key}([[:space:]]*[=:]|[[:space:]]|$)" "$BBB_WEB_ETC_CONFIG"; then
      sed -i --follow-symlinks -E "/^[[:space:]]*${key}([[:space:]]*[=:]|[[:space:]]|$)/d" "$BBB_WEB_ETC_CONFIG"
    fi
    if [ -s "$BBB_WEB_ETC_CONFIG" ] && [ -n "$(tail -c 1 "$BBB_WEB_ETC_CONFIG")" ]; then
      echo >> "$BBB_WEB_ETC_CONFIG"  # do not glue the new key to an unterminated last line
    fi
    echo "${key}=$(openssl rand -base64 32 | sed 's/=//g' | sed 's/+//g' | sed 's/\///g')" >> "$BBB_WEB_ETC_CONFIG"
  done
}

# pageTokenSecret is no longer used: bbb-web makes a new page-token key each time it starts.
# Earlier postinsts wrote it to /etc/bigbluebutton/bbb-web.properties, so drop it there, and
# the beans.presentationService.pageTokenSecret override with it. bbb-web would only warn
# about them at each start.
bbb_drop_page_token_secret() {
  # A regular file, or a symbolic link to one (the edit follows it)
  [ -f "$BBB_WEB_ETC_CONFIG" ] || return 0
  local key
  for key in 'pageTokenSecret' 'beans\.presentationService\.pageTokenSecret'; do
    # Only when there is one: sed -i rewrites the file as a new inode.
    if grep -qE "^[[:space:]]*${key}([[:space:]]*[=:]|[[:space:]]|$)" "$BBB_WEB_ETC_CONFIG"; then
      sed -i --follow-symlinks -E "/^[[:space:]]*${key}([[:space:]]*[=:]|[[:space:]]|$)/d" "$BBB_WEB_ETC_CONFIG"
    fi
  done
}

bbb_config() {
	bbb_new_properties

  bbb_ensure_secrets
  bbb_drop_page_token_secret

	#
	# Update the placementsThreshold and imageTagThreshold
	sed -i 's/placementsThreshold=8000/placementsThreshold=800/g' $SERVLET_DIR/WEB-INF/classes/bigbluebutton.properties
	sed -i 's/imageTagThreshold=8000/imageTagThreshold=800/g'     $SERVLET_DIR/WEB-INF/classes/bigbluebutton.properties

	#
	# Fix links in welcome text
	sed -i 's#<a href="event:http://www.bigbluebutton.org/html5">#<a href="https://www.bigbluebutton.org/html5" target="_blank">#g' \
		$SERVLET_DIR/WEB-INF/classes/bigbluebutton.properties

	sed -i 's#<a href="http://docs.bigbluebutton.org/" target="_blank">#<a href="https://docs.bigbluebutton.org/" target="_blank">#g' \
		$SERVLET_DIR/WEB-INF/classes/bigbluebutton.properties

  if [ ! -L /usr/share/bigbluebutton/nginx/web.nginx ]; then
    ln -s /usr/share/bigbluebutton/nginx/web /usr/share/bigbluebutton/nginx/web.nginx
  fi

  if [[ ! -L /usr/share/bbb-web/logs && -d /usr/share/bbb-web/logs ]]; then  # remove old directory (if exists)
    rm -rf /usr/share/bbb-web/logs
  fi

  if [ ! -L /usr/share/bbb-web/logs ]; then  # create symbolic link
    ln -s /var/log/bigbluebutton /usr/share/bbb-web/logs
  fi
  chown bigbluebutton:bigbluebutton /var/log/bigbluebutton
  touch /var/log/bigbluebutton/bbb-web.log
  chown bigbluebutton:bigbluebutton /var/log/bigbluebutton/bbb-web.log

  update-java-alternatives -s java-1.21.0-openjdk-amd64

  # This drop-in configures the `bbb-web` system service to support `systemd-run --user` in headless environments.
  # It sets the required `XDG_RUNTIME_DIR` and `DBUS_SESSION_BUS_ADDRESS` environment variables so the Java process
  # can communicate with the per-user systemd instance via D-Bus. Additionally, it declares `Wants=` and `After=`
  # dependencies on `user@UID.service` to ensure the user manager is started before the service attempts to interact with it.
  SERVICE_NAME="bbb-web.service"
  DROPIN_DIR="/etc/systemd/system/${SERVICE_NAME}.d"
  DROPIN_FILE="${DROPIN_DIR}/10-user-session.conf"
  BIGBLUEBUTTON_UID=$(id -u bigbluebutton)

  echo "Creating drop-in for $SERVICE_NAME..."

  if [ -f "$DROPIN_FILE" ]; then
      echo "Removing old drop-in for $SERVICE_NAME: $DROPIN_FILE"
      rm $DROPIN_FILE
  fi

  mkdir -p "$DROPIN_DIR"

  tee "$DROPIN_FILE" > /dev/null <<EOF
[Service]
Environment="XDG_RUNTIME_DIR=/run/user/${BIGBLUEBUTTON_UID}"
Environment="DBUS_SESSION_BUS_ADDRESS=unix:path=/run/user/${BIGBLUEBUTTON_UID}/bus"
[Unit]
Wants=user@${BIGBLUEBUTTON_UID}.service
After=user@${BIGBLUEBUTTON_UID}.service
EOF

  echo "Drop-in created sucessfuly: $DROPIN_FILE"
  systemctl daemon-reexec

  # Restart bbb-web to deploy new 
  startService bbb-web.service || echo "bbb-web.service could not be registered or started"
}

case "$1" in
  configure|upgrade|1|2)
  	bbb_config
    ;;

    abort-upgrade|abort-remove|abort-deconfigure)

    ;;

    *)
      echo "## postinst called with unknown argument \`$1'" >&2
    ;;
esac

# dh_installdeb will replace this with shell code automatically
# generated by other debhelper scripts.

exit 0
