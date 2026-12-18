#!/usr/bin/env bash
# Turns this BigBlueButton server into a node of a cluster proxy, and adds the proxy to it, as
# docs/docs/administration/cluster-proxy.md says, step by step and with the guide's own values: the
# job that runs it tests the guide as much as the server. Idempotent. Runs as root after install-bbb.
# Inputs (env): NODE_HOST (default bbb-ci.test), NODE_LABEL (default bbb-ci, the guide's bbb-01),
# PROXY_HOST (required), VARIANT (same-site, or cross-site for the guide's extra step when the proxy
# is on another root domain than the node).
set -euo pipefail

NODE_HOST=${NODE_HOST:-bbb-ci.test}
NODE_LABEL=${NODE_LABEL:-bbb-ci}
PROXY_HOST=${PROXY_HOST:?set PROXY_HOST, the host name the proxy answers to}
VARIANT=${VARIANT:-same-site}
PROXY_ORIGIN="https://$PROXY_HOST"
case "$VARIANT" in
  same-site | cross-site) ;;
  *) echo "VARIANT must be same-site or cross-site, not '$VARIANT'" >&2; exit 2 ;;
esac
echo "node $NODE_HOST, mounted as /$NODE_LABEL on the proxy $PROXY_HOST ($VARIANT)"

# The proxy is this machine under a second name
ip=$(hostname -I | cut -d' ' -f1)
grep -qE "[[:space:]]$PROXY_HOST([[:space:]]|\$)" /etc/hosts || echo "$ip $PROXY_HOST" >> /etc/hosts

# --- Proxy Cluster Server: the guide's two locations, in a server of their own. bbb-install puts
# haproxy on :443 in front of nginx, so this server listens where the BigBlueButton site does.
# The API location is an exact match: the client needs only the index through the proxy (#27074).
listen=$(grep -E '^\s*listen ' /etc/nginx/sites-available/bigbluebutton | grep -vE '[^0-9]80;' | sort -u)
[ -n "$listen" ] || { echo "found no https listen directive in /etc/nginx/sites-available/bigbluebutton" >&2; exit 1; }
cat > /etc/nginx/sites-available/bbb-cluster-proxy <<EOF
# The cluster proxy in front of $NODE_HOST (.github/scripts/cluster-proxy-setup.sh)
server {
$listen
  server_name $PROXY_HOST;
  access_log /var/log/nginx/bbb-cluster-proxy.access.log;

location /$NODE_LABEL/html5client/ {
  proxy_pass https://$NODE_HOST/$NODE_LABEL/html5client/;
  proxy_http_version 1.1;
  proxy_set_header Upgrade \$http_upgrade;
  proxy_set_header Connection "Upgrade";
}

location = /$NODE_LABEL/bigbluebutton/api {
  proxy_pass https://$NODE_HOST/bigbluebutton/api;
  proxy_http_version 1.1;
  proxy_set_header Upgrade \$http_upgrade;
  proxy_set_header Connection "Upgrade";
}
}
EOF
ln -sf /etc/nginx/sites-available/bbb-cluster-proxy /etc/nginx/sites-enabled/bbb-cluster-proxy

# --- BigBlueButton Servers
properties=/etc/bigbluebutton/bbb-web.properties
set_property() { # key value
  if grep -q "^$1=" "$properties"; then sed -i "s|^$1=.*|$1=$2|" "$properties"; else echo "$1=$2" >> "$properties"; fi
}
set_property defaultHTML5ClientUrl "$PROXY_ORIGIN/$NODE_LABEL/html5client/"
set_property presentationBaseURL "https://$NODE_HOST/bigbluebutton/presentation"
set_property graphqlWebsocketUrl "wss://$NODE_HOST/graphql"
set_property graphqlApiUrl "https://$NODE_HOST/api/rest"

html5=/etc/bigbluebutton/bbb-html5.yml
touch "$html5"
yq-go e -i "
  .public.app.basename = \"/$NODE_LABEL/html5client\" |
  .public.app.bbbWebBase = \"https://$NODE_HOST/bigbluebutton\" |
  .public.app.learningDashboardBase = \"https://$NODE_HOST/learning-analytics-dashboard\" |
  .public.media.stunTurnServersFetchAddress = \"https://$NODE_HOST/bigbluebutton/api/stuns\" |
  .public.media.livekit.url = \"wss://$NODE_HOST/livekit\" |
  .public.kurento.wsUrl = \"wss://$NODE_HOST/bbb-webrtc-sfu\" |
  .public.presentation.uploadEndpoint = \"https://$NODE_HOST/bigbluebutton/presentation/upload\" |
  .public.sharedNotes.serverHostname = \"$NODE_HOST\"
" "$html5"
# The CI install sends the client's log to the node (enableHTML5ClientLog), which the guide does not
# cover: the /html5log location answers no CORS preflight, so a client on the proxy's origin cannot
# post to it, and every test would fail on the console guard. Off in this job; see #27074.
# bbb-conf --restart runs /etc/bigbluebutton/bbb-conf/apply-config.sh, where the install put that
# call, so the call goes first; a yq line alone is undone by the restart.
apply_config=/etc/bigbluebutton/bbb-conf/apply-config.sh
if [ -f "$apply_config" ]; then
  sed -i 's/^\(\s*\)enableHTML5ClientLog\b/\1#&/' "$apply_config"
fi
yq-go e -i '.public.clientLog.external.enabled = false' "$html5"

cat > /etc/bigbluebutton/nginx/bbb-cluster.nginx <<EOF
# Enable per-origin CORS
# Required because the HTML5 client is served from the proxy origin while slides (and other requests)
# are fetched directly from this BBB node with credentials
set \$bbb_cors_origin '$PROXY_ORIGIN';

# running in production (static assets)
location /$NODE_LABEL/html5client {
    gzip_static on;
    alias /usr/share/bigbluebutton/html5-client/;
    index index.html;
    try_files \$uri \$uri/ =404;
}

location /$NODE_LABEL/html5client/locales {
  alias /usr/share/bigbluebutton/html5-client/locales;
  autoindex on;
  autoindex_format json;
}
EOF

# bbb-web reads /etc/bigbluebutton/bbb-web.env; only the last JDK_JAVA_OPTIONS assignment counts, so
# the options join an existing line (minus those of an earlier run)
env_file=/etc/bigbluebutton/bbb-web.env
options="-Dgrails.cors.enabled=true -Dgrails.cors.allowCredentials=true -Dgrails.cors.allowedOrigins=$PROXY_ORIGIN,https://$NODE_HOST"
if [ "$VARIANT" = cross-site ]; then
  options="$options -Dserver.servlet.session.cookie.secure=true -Dserver.servlet.session.cookie.same-site=none"
fi
touch "$env_file"
existing=$(sed -n 's/^JDK_JAVA_OPTIONS=//p' "$env_file" | tail -1 | tr ' ' '\n' \
  | grep -vE '^(-D(grails\.cors\.|server\.servlet\.session\.cookie\.)|$)' | tr '\n' ' ' || true)
sed -i '/^JDK_JAVA_OPTIONS=/d' "$env_file"
echo "JDK_JAVA_OPTIONS=${existing}${options}" >> "$env_file"

cat > /etc/bigbluebutton/bbb-graphql-middleware.yml <<EOF
# If you are running a cluster proxy setup, you need to allow the url of the Frontend
# Add an Authorized Cross Origin. See https://docs.bigbluebutton.org/administration/cluster-proxy
server:
  authorized_cross_origin: $PROXY_HOST
EOF

hasura_env=/etc/bigbluebutton/bbb-graphql-server.env
touch "$hasura_env"
sed -i '/^HASURA_GRAPHQL_CORS_DOMAIN=/d' "$hasura_env"
echo "HASURA_GRAPHQL_CORS_DOMAIN=\"$PROXY_ORIGIN\"" >> "$hasura_env"

# --- Restart BigBlueButton. nginx -t first: a bad snippet would otherwise take the node down quietly.
nginx -t
if ! bbb-conf --restart > /tmp/cluster-proxy-restart.log 2>&1; then
  tail -n 60 /tmp/cluster-proxy-restart.log
  echo "bbb-conf --restart failed" >&2
  exit 1
fi
for _ in $(seq 1 90); do
  if curl -sf --max-time 5 "https://$NODE_HOST/bigbluebutton/api" 2>/dev/null | grep -q '<returncode>SUCCESS</returncode>'; then
    echo "the node is up; the client is at $PROXY_ORIGIN/$NODE_LABEL/html5client/"
    exit 0
  fi
  sleep 2
done
echo "bbb-web did not come back after the restart" >&2
exit 1
