# shellcheck shell=bash
# ./bbb-dev run: tmux with a list of the containers on the left and the log of the selected entry
# on the right. Sourced by bbb-dev, whose functions it uses.
#
#   view_run      starts it: a pane per entry, each in a window of its own, and the list. The
#                 pane of the selected entry is swapped next to the list.
#   view_list     the list
#   cmd_follow    the entry of a container: its log, and a shell after Ctrl-C
#   cmd_unfollow  ends such an entry
#
# Keys and looks are in view.tmux.conf; view.test.sh checks all of it without Docker.
# State, in $RUN_DIR (ignored by git): list (group, name and pane of each entry), status (docker
# compose ps), followed/<service> with .pid and .shell, owner (the run that owns the session).

RUN_DIR=data/run
LIST_WIDTH=28

# Its own server, so that it neither reads your settings nor shows up in your sessions
view_tmux() {
  TMUX='' tmux -L "${BBB_TMUX_SOCKET:-bbb-dev}" "$@"
}

# --- the session -----------------------------------------------------------------------------

# Ends the entries (restoring services stopped for a shell), then the server. No input and no
# output: the terminal may be gone.
view_stop() {
  local f
  view_tmux has-session 2>/dev/null || return 0
  for f in "$RUN_DIR"/followed/*.pid; do
    [[ -e $f ]] || continue
    f=${f##*/}
    cmd_unfollow "${f%.pid}" </dev/null >/dev/null 2>&1 || true
    rm -f "$RUN_DIR/followed/${f%.pid}.pid"
  done
  view_tmux kill-server 2>/dev/null || true
}

# The EXIT trap of run: a later run takes over, and then the session is not ours to stop
view_exit() {
  [[ $(cat "$RUN_DIR/owner" 2>/dev/null) != "$$" ]] || view_stop
}

# Records the entry of group $1 named $2 in pane $3
view_add() {
  view_tmux set-option -p -t "$3" @service "$2"
  echo "$1 $2 $3" >> "$RUN_DIR/list"
}

view_run() {
  local all source s group of pane view='' list_pane
  source=$(source_services)
  # with the exited ones, such as init
  all=$(docker compose ps -a --services | sort)
  [[ -n $all ]] || fail "No containers. ./bbb-dev setup first."
  mkdir -p "$RUN_DIR"
  echo $$ > "$RUN_DIR/owner"
  # first: the entries of an earlier session stop with the files that are removed below
  view_stop
  trap 'exit 130' INT TERM HUP
  trap view_exit EXIT
  rm -rf "$RUN_DIR/followed"
  mkdir -p "$RUN_DIR/followed"
  : > "$RUN_DIR/list"
  # BBB_ROOT is for view.tmux.conf; each log starts with this many lines, to scroll and search
  export BBB_ROOT=$PWD BBB_LOG_TAIL=5000

  for group in source image; do
    for s in $all; do
      if grep -qx "$s" <<<"$source"; then of=source; else of=image; fi
      [[ $of == "$group" ]] || continue
      if [[ -z $view ]]; then
        pane=$(view_tmux -f "$DEV/view.tmux.conf" new-session -d -P -F '#{pane_id}' -s bbb \
          -x "$(tput cols)" -y "$(tput lines)" -c "$PWD" ./bbb-dev follow "$s")
        view=$pane
      else
        pane=$(view_tmux new-window -d -P -F '#{pane_id}' -t bbb: -c "$PWD" ./bbb-dev follow "$s")
      fi
      view_add "$group" "$s" "$pane"
    done
  done

  # the list goes left of the first container, in the window that is shown
  list_pane=$(view_tmux split-window -hbf -l $LIST_WIDTH -P -F '#{pane_id}' -t "$view" -c "$PWD" \
    ./bbb-dev view-list)
  view_tmux set-option -p -t "$list_pane" @list 1
  view_tmux set-option -p -t "$list_pane" @service "BBB Dev-Containers"
  view_tmux set-hook -g window-resized "resize-pane -t $list_pane -x $LIST_WIDTH"
  # returns on q; the EXIT trap then ends the server, also after a closed terminal
  view_tmux -u attach-session -t =bbb
}

# --- the list ----------------------------------------------------------------------------------
# view_list holds the state in its locals, which the view_* functions below it read and write:
# names, panes, groups (per entry), rows (lines of the list: an entry's index, or a heading ending
# in /), sel and shown (entry selected and next to the list), top (first row in sight), follow
# (keep the selection in sight), height, drawn (what is on the screen).

view_load() {
  local group='' g n p
  while read -r g n p; do
    [[ $g == "$group" ]] || rows+=("$g/")
    group=$g
    rows+=("${#names[@]}")
    names+=("$n") panes+=("$p") groups+=("$g")
  done < "$RUN_DIR/list"
}

# Prints "service|state|health|exit code" per container. A running container from source is
# "unhealthy" also when its process ended or waits for a fix, where an earlier process still
# answers (sbt keeps it after a failed compile) and Docker says healthy or starting.
view_status() {
  local source id name state health code
  source=" $(source_services | tr '\n' ' ') "
  docker compose ps -a --format '{{.ID}}|{{.Service}}|{{.State}}|{{.Health}}|{{.ExitCode}}' |
    while IFS='|' read -r id name state health code; do
      if [[ $source == *" $name "* && $state == running ]]; then
        # docker logs: one call per container, quicker than docker compose logs
        ! docker logs --tail $LOG_ENDED_LINES "$id" 2>&1 | log_ended || health=unhealthy
      fi
      echo "$name|$state|$health|$code"
    done
}

# Asks for the status every few seconds, as long as the list runs
view_watch_status() {
  while kill -0 $$ 2>/dev/null; do
    view_status > "$RUN_DIR/status.new" && mv "$RUN_DIR/status.new" "$RUN_DIR/status"
    sleep 3
  done
}

# The colour of the status dot for "state|health|exit code"
view_colour() {
  case $1 in
    'running||'* | 'running|healthy|'*) echo 32 ;; # green: up
    'running|unhealthy|'* | dead* | restarting*) echo 31 ;; # red: ended or crashes
    'exited||0') echo 90 ;;                        # grey: done, such as init
    exited*) echo 31 ;;
    *) echo 33 ;; # yellow: starting
  esac
}

view_scroll() {
  local at
  if ((follow)); then
    for at in "${!rows[@]}"; do [[ ${rows[at]} != "$sel" ]] || break; done
    # above the first entry of a group, its heading too
    ((at > top)) || top=$((at > 0 ? at - 1 : 0))
    ((at < top + height)) || top=$((at - height + 1))
  fi
  # no further than the last row at the bottom
  ((top <= ${#rows[@]} - height)) || top=$((${#rows[@]} - height))
  ((top >= 0)) || top=0
}

view_draw() {
  local status dead row i mark colour entry reverse line frame='' width=$((LIST_WIDTH - 2))
  status=" $(tr '\n' ' ' < "$RUN_DIR/status") "
  dead=" $(tmux list-panes -s -t bbb -F '#{pane_dead}#{pane_id}' | tr '\n' ' ')"
  for ((row = top; row < ${#rows[@]} && row < top + height; row++)); do
    ((row == top)) || frame+=$'\n'
    i=${rows[row]}
    if [[ $i == */ ]]; then
      frame+=$'\033[1m'$i$'\033[0m\033[K'
      continue
    fi
    mark=' ' colour=0
    if [[ $status == *" ${names[i]}|"* ]]; then
      entry=${status#*" ${names[i]}|"}
      mark=● colour=$(view_colour "${entry%% *}")
      # stopped on purpose for a shell, which the healthcheck does not see
      [[ ${groups[i]} != source || ! -e $RUN_DIR/followed/${names[i]}.shell ]] || colour=33
    fi
    # x: the process of the pane ended; r starts it again
    [[ $dead != *" 1${panes[i]} "* ]] || mark=x
    reverse=''
    ((i != sel)) || reverse=$'\033[7m'
    # as wide as the pane, so that nothing of an earlier line stays
    printf -v line '\033[%sm%s\033[0m %s%-*.*s\033[0m' "$colour" "$mark" "$reverse" $width $width "${names[i]}"
    frame+=$line
  done
  ((row - top >= height)) || frame+=$'\n\033[J'
  # only a changed list is written, over the old one: clearing the screen first would flicker
  if [[ $height$frame != "$drawn" ]]; then
    printf '\033[H%s' "$frame"
    drawn=$height$frame
  fi
}

# Does what key $1 stands for. U and D are the mouse wheel and g a click (view.tmux.conf).
view_key() {
  local row i
  case $1 in
    U) follow=0 top=$((top - 1)) && return ;;
    D) follow=0 top=$((top + 1)) && return ;;
    k | $'\033[A') ((sel == 0)) || sel=$((sel - 1)) ;;
    j | $'\033[B') ((sel == ${#names[@]} - 1)) || sel=$((sel + 1)) ;;
    g)
      row=$(tmux show-options -gqv @click)
      i=${rows[top + row]:-/}
      [[ $i == */ ]] || sel=$i
      ;;
    '') tmux select-pane -t "${panes[sel]}" ;;
    r)
      # unfollow first: it ends a shell that stopped the service
      (
        cmd_unfollow "${names[sel]}" || true
        tmux respawn-pane -k -t "${panes[sel]}"
      ) </dev/null >/dev/null 2>&1 &
      ;;
    /)
      tmux select-pane -t "${panes[sel]}"
      tmux copy-mode -t "${panes[sel]}"
      # no -t: the pane is the selected one now, and command-prompt would replace a pane id such
      # as %1 with what you type
      tmux command-prompt -p "search up:" "send -X search-backward '%%'"
      ;;
    q) tmux detach-client ;;
    *) return 0 ;;
  esac
  follow=1
  if ((sel != shown)); then
    tmux swap-pane -d -s "${panes[sel]}" -t "${panes[shown]}"
    shown=$sel
  fi
}

view_list() {
  local names=() panes=() groups=() rows=() sel=0 shown=0 top=0 follow=1 height drawn='' key rest
  view_load
  trap '' INT
  : > "$RUN_DIR/status"
  view_watch_status </dev/null >/dev/null 2>&1 &
  # the alternate screen keeps no history, which would collect copies of the list. No echo, also
  # between two reads, where the keys of a fast mouse wheel arrive.
  printf '\033[?1049h\033[?25l'
  stty -echo -icanon
  while :; do
    height=$(tmux display-message -p -t "$TMUX_PANE" '#{pane_height}')
    view_scroll
    view_draw
    # looks again every few seconds for changes of the status
    IFS= read -rsn1 -t 3 key || continue
    [[ $key != $'\033' ]] || { read -rsn2 -t 1 rest && key+=$rest; }
    # a tmux command that fails, such as on a dead pane, must not end the list
    view_key "$key" || true
  done
}

# --- the entries -------------------------------------------------------------------------------

# Follows the log of the container of service $1. Ctrl-C opens a shell: for a service from source
# in a new container of it, with the service stopped (service_shell), else next to its process.
# Leaving the shell follows the log again. Started again (r) it restarts the container first.
cmd_follow() {
  local service=$1 state=$RUN_DIR/followed/$1 from_source='' interrupted
  ! grep -qx "$service" <<<"$(source_services)" || from_source=1
  [[ ! -e $state ]] || docker compose restart "$service"
  touch "$state"
  echo $$ > "$state.pid"
  while :; do
    interrupted=''
    trap 'interrupted=1' INT
    docker compose logs -f --tail "${BBB_LOG_TAIL:-500}" "$service" || true
    trap - INT
    [[ -n $interrupted ]] || return 0
    touch "$state.shell"
    if [[ -n $from_source ]]; then
      service_shell "$service"
    elif docker compose exec -T "$service" sh -c : </dev/null >/dev/null 2>&1; then
      printf '\nShell in %s; its process keeps running. exit goes back to the log.\n' "$service"
      docker compose exec -e BBB_SHELL=1 "$service" sh -c "$SHELL_IN" || true
    fi
    rm -f "$state.shell"
  done
}

# Ends the shell of entry $1, starting the service again if the shell had stopped it, then ends
# cmd_follow with what it started. A shell would outlive its pane.
cmd_unfollow() {
  local service=$1 state=$RUN_DIR/followed/$1 pid project
  pid=$(cat "$state.pid" 2>/dev/null) || return 0
  if [[ -e $state.shell ]]; then
    rm -f "$state.shell"
    # first the script, so that it does not react to the end of its shell
    kill -STOP "$pid" 2>/dev/null || true
    if grep -qx "$service" <<<"$(source_services)"; then
      project=$(docker compose config | sed -n 's/^name: //p' | head -n 1)
      docker ps -aq --filter "label=com.docker.compose.project=$project" \
        --filter label=com.docker.compose.oneoff=True --filter "label=com.docker.compose.service=$service" |
        xargs docker rm -f >/dev/null 2>&1 || true
      docker compose up -d --no-deps "$service"
    else
      # shellcheck disable=SC2016 # expanded by the shell in the container
      docker compose exec -T "$service" sh -c \
        'kill -HUP $(grep -l BBB_SHELL= /proc/[0-9]*/environ 2>/dev/null | cut -d/ -f3) 2>/dev/null' </dev/null || true
    fi
  fi
  # tmux starts the pane's process as the leader of its own process group
  kill -KILL -- "-$pid" 2>/dev/null || true
}
