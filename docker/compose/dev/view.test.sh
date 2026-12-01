#!/usr/bin/env bash
# Checks ./bbb-dev run (view.sh, view.tmux.conf) with a stand-in for docker, so no containers are
# needed or touched: ./docker/compose/dev/view.test.sh (needs tmux; takes about a minute)
set -euo pipefail
repo=$(cd "$(dirname "$0")/../../.." && pwd)
t=$(mktemp -d "${TMPDIR:-/tmp}/bbb-view-test.XXXXXX")
export BBB_TMUX_SOCKET=bbb-view-test

# a copy of the checkout, so that a running ./bbb-dev run is not disturbed
mkdir -p "$t/docker/compose/dev" "$t/stub"
cp "$repo/bbb-dev" "$t/"
cp "$repo"/docker/compose/dev/view.{sh,tmux.conf} "$t/docker/compose/dev/"
printf '%s\n' COMPOSE_FILE=docker-compose.yml:docker/compose/dev/akka.yml \
  BBB_DOMAIN=bbb.test BBB_SHARED_SECRET=testsecret > "$t/.env"
printf '%s\n' 'a1|apps-akka|running|healthy|0' 'n1|nginx|running|unhealthy|0' 'r1|redis|running||0' > "$t/ps"
cat > "$t/stub/docker" <<STUB
#!/bin/bash
echo "\$*" >> "$t/docker.log"
case "\$*" in
  'compose ps -a --services') printf 'apps-akka\nnginx\nredis\n' ;;
  'compose ps -a --format'*) cat "$t/ps" ;;
  'compose logs --no-log-prefix --tail'*|'logs --tail'*) [ ! -e "$t/ended" ] || echo '[Command exited with 1]' ;;
  'compose run'*) echo IN-SHELL; exec bash --norc -i ;;
  'compose logs'*) for i in \$(seq 50); do echo "line \$i of \${@: -1}"; [ \$i = 5 ] && echo NEEDLE; done; exec sleep 300 ;;
  'compose exec -e'*) echo IN-SHELL; exec bash --norc -i ;;
esac
STUB
printf '#!/bin/sh\necho "$*" >> "%s/open.log"\n' "$t" > "$t/stub/open"
cp "$t/stub/open" "$t/stub/xdg-open"
chmod +x "$t"/stub/*

# the terminal that run shows up in
term() { tmux -L bbb-view-test-term -f /dev/null "$@"; }
trap 'term kill-server 2>/dev/null || true; tmux -L $BBB_TMUX_SOCKET kill-server 2>/dev/null || true' EXIT

screen() { term capture-pane -p -t t; }
# Waits up to 15 s for the command to succeed
expect() {
  local what=$1 i
  shift
  for ((i = 0; i < 75; i++)); do
    if "$@" >/dev/null 2>&1; then
      echo "ok: $what"
      return
    fi
    sleep 0.2
  done
  echo "FAILED: $what (files in $t)" >&2
  screen >&2 || true
  exit 1
}
shows() { screen | grep -qF -- "$1"; }
logged() { grep -qF -- "$1" "$t/$2"; }
key() { term send-keys -t t "$@" && sleep 0.5; }
# a click or wheel step (button $1) at column $2, line $3
mouse() { key -l "$(printf '\033[<%s;%s;%sM\033[<%s;%s;%sm' "$1" "$2" "$3" "$1" "$2" "$3")"; }

term new-session -d -s t -x 120 -y 14 -c "$t" "PATH='$t/stub:$PATH' ./bbb-dev run; echo RUN-ENDED; sleep 60"
expect "the list with its groups" shows 'source/'
expect "the log of the first container" shows 'line 50 of apps-akka'
expect "the status dots" shows '● redis'
expect "the keys of the list" shows 'LIST'

# the dot of apps-akka, which runs from source: its colour is in the escape codes
# line 3 of the screen is its entry
dot() { term capture-pane -e -p -t t | sed -n 3p | grep -qF "[$1m●"; }
expect "green when healthy" dot 32
printf '%s\n' 'a1|apps-akka|running|starting|0' 'n1|nginx|running|unhealthy|0' 'r1|redis|running||0' > "$t/ps"
expect "yellow while a source service builds" dot 33
printf '%s\n' 'a1|apps-akka|running|unhealthy|0' 'n1|nginx|running|unhealthy|0' 'r1|redis|running||0' > "$t/ps"
expect "red when Docker says unhealthy" dot 31
printf '%s\n' 'a1|apps-akka|running|starting|0' 'n1|nginx|running|unhealthy|0' 'r1|redis|running||0' > "$t/ps"
touch "$t/ended"
expect "red once its process ended" dot 31
# sbt keeps the earlier process after a failed compile: healthy, but waiting for a fix
printf '%s\n' 'a1|apps-akka|running|healthy|0' 'n1|nginx|running|unhealthy|0' 'r1|redis|running||0' > "$t/ps"
sleep 4
expect "red while it waits for a fix, though healthy" dot 31
# restart: unless-stopped restarts a crashing container
rm "$t/ended"
printf '%s\n' 'a1|apps-akka|restarting||1' 'n1|nginx|running|unhealthy|0' 'r1|redis|running||0' > "$t/ps"
expect "red while it crashes and restarts" dot 31

# a terminal too short for the list: the wheel scrolls it without changing the selection
term resize-window -t t -y 6
sleep 1
for _ in 1 2 3; do mouse 65 5 3; done
gone() { ! screen | grep -qF -- "$1"; }
expect "the wheel scrolls the list" gone 'source/'
expect "the wheel keeps the selection" shows 'line 50 of apps-akka'
for _ in 1 2 3; do mouse 64 5 3; done
expect "the wheel scrolls back" shows 'source/'
term resize-window -t t -y 14

key j
expect "j selects the next container" shows 'line 50 of nginx'
mouse 0 5 3
expect "a click selects" shows 'line 50 of apps-akka'

key /
key NEEDLE Enter
expect "search" shows 'SEARCH'
expect "the match" shows 'NEEDLE'
key q
key C-a
expect "the list is still there after a search" shows 'LIST'
key C-a

key C-c
expect "Ctrl-C opens a shell" shows 'IN-SHELL'
expect "Ctrl-C stops the service" logged 'compose stop apps-akka' docker.log
key C-a
key r
expect "r restarts the container" logged 'compose restart apps-akka' docker.log

mouse 0 5 14
expect "the button opens API Mate" logged 'sharedSecret=testsecret' open.log
if shows testsecret; then
  echo "FAILED: the shared secret is on the screen" >&2
  exit 1
fi

# still on apps-akka, which runs from source: only there does a shell stop the service
key Enter
key C-c
expect "a shell again" shows 'IN-SHELL'
: > "$t/docker.log"
key C-a
key q
expect "q quits" shows 'RUN-ENDED'
expect "quitting starts what a shell had stopped" logged 'compose up -d --no-deps apps-akka' docker.log
echo "All checks passed."
