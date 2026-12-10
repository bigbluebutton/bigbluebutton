#!/usr/bin/env bash
# Checks with curl that the node and the proxy cluster-proxy-setup.sh set up answer as the cluster
# proxy guide expects, before any browser test runs: a broken setup fails here, naming the request,
# instead of as a wall of red tests. Inputs (env): the setup script's NODE_HOST, NODE_LABEL,
# PROXY_HOST and VARIANT, BBB_SECRET (the node's shared secret) and CURL_OPTS (extra curl options,
# e.g. -k on a server whose certificate does not cover the proxy name). Exits 1 when a check fails.
set -uo pipefail

NODE_HOST=${NODE_HOST:-bbb-ci.test}
NODE_LABEL=${NODE_LABEL:-bbb-ci}
PROXY_HOST=${PROXY_HOST:?set PROXY_HOST, the host name the proxy answers to}
VARIANT=${VARIANT:-same-site}
BBB_SECRET=${BBB_SECRET:?set BBB_SECRET, the shared secret of the node}
PROXY_ORIGIN="https://$PROXY_HOST"
OTHER_ORIGIN="https://another-origin.test"
API="https://$NODE_HOST/bigbluebutton/api"

# shellcheck disable=SC2086
curl_() { curl -s --max-time 20 ${CURL_OPTS:-} "$@"; }
code() { curl_ -o /dev/null -w '%{http_code}' "$@"; }
response_headers() { curl_ -o /dev/null -D - "$@" | tr -d '\r'; }
has_header() { grep -qi "^$2: $3\$" <<<"$1"; } # headers, name, value
checksum() { printf '%s' "$1$2$BBB_SECRET" | sha256sum | cut -d' ' -f1; } # call, query

failed=0
check() { # description, status of the check, details shown on failure
  if [ "$2" -eq 0 ]; then
    echo "PASS  $1"
  else
    echo "FAIL  $1"
    [ -n "${3:-}" ] && sed 's/^/      /' <<<"$3"
    failed=1
  fi
}

echo "node $NODE_HOST, proxy $PROXY_ORIGIN/$NODE_LABEL/ ($VARIANT)"

# 1. the proxy serves the client
body=$(curl_ "$PROXY_ORIGIN/$NODE_LABEL/html5client/")
grep -qi '<!doctype html' <<<"$body"
check "the proxy serves the client at /$NODE_LABEL/html5client/" $? "$(head -c 300 <<<"$body")"

# 2. the proxy forwards the API index, which names the node's GraphQL endpoints
index=$(curl_ -H 'Content-Type: application/json' "$PROXY_ORIGIN/$NODE_LABEL/bigbluebutton/api")
grep -q "\"graphqlWebsocketUrl\" *: *\"wss://$NODE_HOST/graphql\"" <<<"$index"
check "the API index through the proxy advertises wss://$NODE_HOST/graphql" $? "$(head -c 400 <<<"$index")"
grep -q "\"graphqlApiUrl\" *: *\"https://$NODE_HOST/api/rest\"" <<<"$index"
check "the API index through the proxy advertises https://$NODE_HOST/api/rest" $? "$(head -c 400 <<<"$index")"

# 2b. the proxy forwards nothing of the API but its index
status=$(code "$PROXY_ORIGIN/$NODE_LABEL/bigbluebutton/api/getMeetings")
[ "$status" = 404 ]
check "the proxy does not forward the rest of the API (HTTP $status for getMeetings)" $?

# 3. a join redirects to the client on the proxy, with the node's session cookie
meeting="cluster-proxy-smoke-$(date +%s)"
query="meetingID=$meeting&name=$meeting"
created=$(curl_ "$API/create?$query&checksum=$(checksum create "$query")")
grep -q '<returncode>SUCCESS</returncode>' <<<"$created"
check "create a meeting on the node" $? "$(head -c 300 <<<"$created")"
query="meetingID=$meeting&fullName=smoke&role=MODERATOR"
join=$(response_headers "$API/join?$query&checksum=$(checksum join "$query")")
location=$(sed -n 's/^[Ll]ocation: //p' <<<"$join")
[[ "$location" == "$PROXY_ORIGIN/$NODE_LABEL/html5client/?sessionToken="* ]]
check "a join redirects to the client on the proxy" $? "$join"
cookie=$(grep -i '^set-cookie: JSESSIONID' <<<"$join")
[ -n "$cookie" ]
check "a join sets the node's session cookie" $? "$join"
if [ "$VARIANT" = cross-site ]; then
  grep -qi 'samesite=none' <<<"$cookie"
  check "cross-site: the session cookie is SameSite=None" $? "$cookie"
fi
query="meetingID=$meeting"
curl_ -o /dev/null "$API/end?$query&checksum=$(checksum end "$query")"

# 4. bbb-web lets the proxy origin read its answers with credentials, and no other origin
headers=$(response_headers -X OPTIONS "$API/stuns" -H "Origin: $PROXY_ORIGIN" -H 'Access-Control-Request-Method: GET')
has_header "$headers" access-control-allow-origin "$PROXY_ORIGIN" && has_header "$headers" access-control-allow-credentials true
check "bbb-web allows the proxy origin with credentials (preflight of /api/stuns)" $? "$headers"
status=$(code -X OPTIONS "$API/stuns" -H "Origin: $OTHER_ORIGIN" -H 'Access-Control-Request-Method: GET')
[ "$status" = 403 ]
check "bbb-web refuses another origin (HTTP $status)" $?

# 5. Hasura lets the client call its REST endpoints with credentials and its session header
headers=$(response_headers -X OPTIONS "https://$NODE_HOST/api/rest/meetingStaticData" -H "Origin: $PROXY_ORIGIN" \
  -H 'Access-Control-Request-Method: GET' -H 'Access-Control-Request-Headers: x-session-token')
has_header "$headers" access-control-allow-origin "$PROXY_ORIGIN" && has_header "$headers" access-control-allow-credentials true
check "Hasura allows the proxy origin with credentials (preflight of /api/rest/meetingStaticData)" $? "$headers"

# 6. the GraphQL middleware accepts websockets from the proxy origin only
handshake() {
  curl_ --http1.1 --max-time 5 -o /dev/null -w '%{http_code}' "https://$NODE_HOST/graphql" -H "Origin: $1" \
    -H 'Connection: Upgrade' -H 'Upgrade: websocket' -H 'Sec-WebSocket-Version: 13' \
    -H 'Sec-WebSocket-Key: dGhlIHNhbXBsZSBub25jZQ==' -H 'Sec-WebSocket-Protocol: graphql-transport-ws' 2>/dev/null
}
status=$(handshake "$PROXY_ORIGIN")
[ "$status" = 101 ]
check "the GraphQL middleware accepts a websocket from the proxy origin (HTTP $status)" $?
status=$(handshake "$OTHER_ORIGIN")
[ "$status" = 403 ]
check "the GraphQL middleware refuses a websocket from another origin (HTTP $status)" $?

# 7. slides carry the proxy origin (also on a 401, so no session is needed)
headers=$(response_headers -I "https://$NODE_HOST/bigbluebutton/presentation/a/a/a/svg/1" -H "Origin: $PROXY_ORIGIN")
has_header "$headers" access-control-allow-origin "$PROXY_ORIGIN"
check "slides are served with the proxy origin (\$bbb_cors_origin reached nginx)" $? "$headers"

# 8. the shared notes export API answers the proxy origin
status=$(code -X OPTIONS "https://$NODE_HOST/hocuspocus/api/documents/x" -H "Origin: $PROXY_ORIGIN")
[ "$status" = 204 ]
check "the shared notes API answers a preflight from the proxy origin (HTTP $status)" $?

# 9. every service is up
services="bbb-web bbb-apps-akka bbb-graphql-middleware bbb-shared-notes-server livekit-server nginx haproxy"
# shellcheck disable=SC2086
systemctl is-active --quiet $services && systemctl list-units --type=service --state=running --no-legend 'bbb-graphql-server@*' | grep -q .
# shellcheck disable=SC2086
check "the services are active" $? "$(systemctl is-active $services 'bbb-graphql-server@*' 2>&1 | paste -sd' ')"

# 10. akka-apps took the client settings override; it names the keys it does not know (livekit.url,
# until the fix of #27074 is in) and refuses a broken file only under clientSettingsOverrideStrictValidation
override=$(journalctl -u bbb-apps-akka --since '-15 min' --no-pager 2>/dev/null | grep 'Client settings override file' || true)
! grep -qE 'shape-mismatch|type-mismatch|invalid-yaml' <<<"$override"
check "bbb-html5.yml is a valid client settings override" $? "$override"
grep 'unknown-key' <<<"$override" | sed 's/^.*unknown-key/      note: unknown-key/' || true

exit $failed
