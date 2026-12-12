#!/bin/sh
# Renders the stack's configuration into env/.state/conform, which the
# services mount at /etc/bigbluebutton/conform:
#   bbb-web.properties   Tier 1's, plus the profile in force, if any
#   bbb-apps-akka.conf   Tier 1's, plus the profile's akka-apps settings, if
#                        it has any
#   certs/               the CA and nginx's certificate (certs.sh)
#   conform.env          the variables the runner reads
# and, once, env/.state/tokens.env: the tap's and the sink's tokens, which
# the two services and the runner read.
#
#   render.sh [profile]  a name in env/bbb-web/profiles/, or default; without
#                        one, the profile profile.sh last put in force
set -eu
here=$(cd "$(dirname "$0")" && pwd)
env_dir=$(dirname "$here")
out=$env_dir/.state/conform
. "$here/tier1.env"

profile=${1:-$(cat "$env_dir/.state/profile" 2>/dev/null || true)}
[ "$profile" != default ] || profile=
mkdir -p "$out"
"$here/certs.sh" "$out/certs" "$env_dir/.state/ca"

subst() {
	sed -e "s|@SALT@|$TIER1_SALT|g" "$1"
}

# write_changed FILE: writes stdin to FILE if that changes it. In place, so a
# running service reads it after a restart, and untouched otherwise:
# profile.sh reads the file's time. Mode 0644, since bbb-web silently ignores
# an override file it can't read.
write_changed() {
	tmp=$(mktemp)
	cat > "$tmp"
	if ! cmp -s "$tmp" "$1"; then
		cat "$tmp" > "$1"
	fi
	rm -f "$tmp"
	chmod 644 "$1"
}
{
	subst "$env_dir/bbb-web/tier1.properties.in"
	if [ -n "$profile" ]; then
		printf '\n# bbb-conform profile %s\n' "$profile"
		cat "$env_dir/bbb-web/profiles/$profile.properties"
	fi
} | write_changed "$out/bbb-web.properties"
# A profile can also carry akka-apps settings, in NAME.akka.conf next to
# its properties: HOCON, where a later value of a key wins too.
{
	subst "$env_dir/akka-apps/bbb-apps-akka.conf.in"
	if [ -n "$profile" ] && [ -f "$env_dir/bbb-web/profiles/$profile.akka.conf" ]; then
		printf '\n// bbb-conform profile %s\n' "$profile"
		cat "$env_dir/bbb-web/profiles/$profile.akka.conf"
	fi
} | write_changed "$out/bbb-apps-akka.conf"

tokens=$env_dir/.state/tokens.env
if [ ! -s "$tokens" ]; then
	token() { od -An -N16 -tx1 /dev/urandom | tr -d ' \n'; }
	(umask 077 && printf 'BBB_TAP_TOKEN=%s\nBBB_SINK_TOKEN=%s\n' "$(token)" "$(token)" > "$tokens")
fi
# shellcheck source=/dev/null # made just above
. "$tokens"

# The TURN servers' shared secret, from the file bbb-web reads, so the stuns
# cases can check the credentials it hands out. Every TurnServer there must
# use the same one: bbb-web lists the servers in no fixed order (a HashSet),
# and the cases check whichever comes first.
turn_secret=$(sed -n '/TurnServer"/,/<\/bean>/s/.*index="0" value="\([^"]*\)".*/\1/p' "$here/../bbb-web/turn-stun-servers.xml" | sort -u)
[ -n "$turn_secret" ] || { echo "render.sh: no TURN secret in bbb-web/turn-stun-servers.xml" >&2; exit 1; }
[ "$(printf '%s\n' "$turn_secret" | wc -l)" -eq 1 ] || { echo "render.sh: the TURN servers in bbb-web/turn-stun-servers.xml must share one secret" >&2; exit 1; }

cat > "$out/conform.env" <<END
export BBB_URL=https://localhost:8443/bigbluebutton/
export BBB_SECRET=$TIER1_SALT
export BBB_WEB_DIRECT_URL=http://localhost:8090
export BBB_TAP_URL=http://localhost:8099
export BBB_TAP_TOKEN=$BBB_TAP_TOKEN
export BBB_SINK_URL=https://sink.test:8444
export BBB_SINK_READ_URL=https://localhost:8444
export BBB_SINK_HTTP_URL=http://sink.test:8445
export BBB_SINK_LOCAL_URL=https://127.0.0.1:8444
export BBB_SINK_TOKEN=$BBB_SINK_TOKEN
export BBB_FIXTURE_URL=https://sink.test:8444/fixtures
export TURN_SECRET=$turn_secret
export BBB_PROFILE_CMD=$here/profile.sh
export BBB_SHIPPED_SETTINGS=1
export BBB_RECORDINGS_UNPROCESSED=1
export BBB_OWN_PLUGIN_MANIFEST=https://localhost:8443/plugins/conform/manifest.json
export SSL_CERT_FILE=$out/certs/bundle.pem
END
