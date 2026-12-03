#!/bin/bash -e

BBB_WEB_ETC_CONFIG=/etc/bigbluebutton/bbb-web.properties
BBB_WEB_PACKAGED_CONFIG=/usr/share/bbb-web/WEB-INF/classes/bigbluebutton.properties
# SHA-256 of the retired default secret that BootStrap.groovy refuses
RETIRED_SECRET_SHA256=f85c8c2934b5a89cea99f26c887ecef1216d900e8652bba4ac9a7982d68ec96a

# The value of key $1 in properties file $2, as bbb-web reads it: the last line of the key wins,
# and the key is separated from its value by "=", ":" or whitespace (a key alone has an empty
# value). Trailing whitespace is dropped.
property_value() {
  sed -nE "s/^[[:space:]]*$1([[:space:]]*[=:]|[[:space:]]|$)[[:space:]]*//p" "$2" \
    | tail -n 1 | sed -e 's/[[:space:]]*$//'
}

# A value bbb-web can use as a secret: not empty, not the placeholder $2 and not the
# ${securitySalt} reference (pageTokenSecret=${securitySalt} shipped up to 4.0.2).
# Other ${...} references, e.g. ${BBB_API_SECRET} resolved from bbb-web.env, are kept.
is_usable_secret() {
  [ -n "$1" ] && [ "$1" != "$2" ] && [ "$1" != '${securitySalt}' ]
}

#
# Older postinsts wrote generated secrets into the packaged
# bigbluebutton.properties, which this upgrade replaces. Copy each one that
# /etc/bigbluebutton/bbb-web.properties has no usable value for (no key, an
# empty value, the placeholder or the ${securitySalt} reference), so the secrets
# in use survive the upgrade. The pageTokenSecret=${securitySalt} shipped up to
# 4.0.2 is not copied: the postinst then generates an independent value.
# Only essential packages are guaranteed in a preinst: use grep, sed and
# coreutils only.
#
# $1 = key, $2 = placeholder shipped in the packaged file
keep_packaged_secret() {
  key=$1
  placeholder=$2

  if [ -f "$BBB_WEB_ETC_CONFIG" ]; then
    etc_value=$(property_value "$key" "$BBB_WEB_ETC_CONFIG")
    if is_usable_secret "$etc_value" "$placeholder"; then
      return 0
    fi
  fi
  if [ ! -f "$BBB_WEB_PACKAGED_CONFIG" ]; then
    return 0
  fi

  secret=$(property_value "$key" "$BBB_WEB_PACKAGED_CONFIG")
  if ! is_usable_secret "$secret" "$placeholder"; then
    return 0
  fi
  if [ "$(printf '%s' "$secret" | sha256sum | cut -d ' ' -f 1)" = "$RETIRED_SECRET_SHA256" ]; then
    return 0
  fi

  mkdir -p /etc/bigbluebutton
  # The file may be a symbolic link (configuration management): the edits below follow it and
  # write to its target. The packaged file holding the only copy of the secret is replaced
  # right after this script, so with a link to a missing file stop the upgrade instead.
  if [ -L "$BBB_WEB_ETC_CONFIG" ] && [ ! -e "$BBB_WEB_ETC_CONFIG" ]; then
    echo "Error: $BBB_WEB_ETC_CONFIG is a symbolic link to a missing file, so the ${key} in use cannot be kept there. Fix the link and run the upgrade again." >&2
    exit 1
  fi
  if [ ! -e "$BBB_WEB_ETC_CONFIG" ]; then
    touch "$BBB_WEB_ETC_CONFIG"
    chmod 0644 "$BBB_WEB_ETC_CONFIG"
  fi
  # A directory, or a link to /dev/null or another non-regular file, cannot hold the secret
  if [ ! -f "$BBB_WEB_ETC_CONFIG" ]; then
    echo "Error: $BBB_WEB_ETC_CONFIG is not a regular file, so the ${key} in use cannot be kept there. Make it a regular file and run the upgrade again." >&2
    exit 1
  fi
  # Drop the lines of the key (the last one, which bbb-web reads, is unusable), so the file
  # keeps a single one. Only when there is one: sed -i rewrites the file as a new inode.
  if grep -qE "^[[:space:]]*${key}([[:space:]]*[=:]|[[:space:]]|$)" "$BBB_WEB_ETC_CONFIG"; then
    sed -i --follow-symlinks -E "/^[[:space:]]*${key}([[:space:]]*[=:]|[[:space:]]|$)/d" "$BBB_WEB_ETC_CONFIG"
  fi
  if [ -s "$BBB_WEB_ETC_CONFIG" ] && [ -n "$(tail -c 1 "$BBB_WEB_ETC_CONFIG")" ]; then
    echo >> "$BBB_WEB_ETC_CONFIG"
  fi
  printf '%s=%s\n' "$key" "$secret" >> "$BBB_WEB_ETC_CONFIG"
  echo "Kept the existing ${key} in $BBB_WEB_ETC_CONFIG"
}

case "$1" in
    upgrade|2)
        keep_packaged_secret securitySalt CHANGE_ME_API_SECRET
        keep_packaged_secret pageTokenSecret CHANGE_ME_PAGE_TOKEN_SECRET
    ;;

    install|1)
    ;;

    abort-upgrade)
    ;;

    *)
        echo "## preinst called with unknown argument \`$1'" >&2
    ;;
esac
