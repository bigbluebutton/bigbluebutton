#!/usr/bin/env bash
# Decides whether the cluster-proxy job runs for this workflow run.
# Inputs (env): EVENT_NAME, HAS_LABEL (true/false), DISPATCH_JOBS, REF_NAME, BEFORE_SHA.
# Outputs ($GITHUB_OUTPUT): cluster_proxy=true|false, reason=label|paths|dispatch|release-push|unknown-base|none
set -euo pipefail

# What a client served by a proxy reaches on the node, the pieces that answer it, and the job's own files
prefixes=(
  bigbluebutton-html5/
  bigbluebutton-web/
  bbb-graphql-middleware/
  bbb-graphql-server/
  bbb-shared-notes-server/
  build/packages-template/bbb-config/
  build/packages-template/bbb-livekit/
  build/packages-template/bbb-shared-notes-server/
  build/packages-template/bbb-web/
  bigbluebutton-tests/playwright/cluster/
  bigbluebutton-tests/playwright/core/
  .github/actions/install-bbb/
  .github/scripts/cluster-proxy-gate.sh
  .github/scripts/cluster-proxy-setup.sh
  .github/scripts/cluster-proxy-smoke.sh
  .github/workflows/automated-tests.yml
  docs/docs/administration/cluster-proxy.md
)
# Translations change nothing a proxy sees
excluded=(
  bigbluebutton-html5/public/locales/
)

decide() {
  echo "cluster_proxy=$1" >> "${GITHUB_OUTPUT:-/dev/stdout}"
  echo "reason=$2" >> "${GITHUB_OUTPUT:-/dev/stdout}"
  echo "cluster-proxy job: run=$1 ($2)"
  exit 0
}

touches_cluster_proxy() {
  local f p
  while IFS= read -r f; do
    for p in "${excluded[@]}"; do
      [[ "$f" == "$p"* ]] && continue 2
    done
    for p in "${prefixes[@]}"; do
      if [[ "$f" == "$p"* ]]; then
        echo "  changed: $f"
        return 0
      fi
    done
  done
  return 1
}

case "${EVENT_NAME:-}" in
  workflow_dispatch)
    [[ "${DISPATCH_JOBS:-all}" == "all" || "${DISPATCH_JOBS:-}" == "cluster-proxy" ]] && decide true dispatch
    decide false none
    ;;
  pull_request)
    [[ "${HAS_LABEL:-false}" == "true" ]] && decide true label
    if ! git rev-parse -q --verify HEAD^1 >/dev/null; then decide true unknown-base; fi
    touches_cluster_proxy < <(git diff --name-only HEAD^1 HEAD) && decide true paths
    decide false none
    ;;
  push)
    [[ "${REF_NAME:-}" == *-release ]] && decide true release-push
    if [[ -z "${BEFORE_SHA:-}" || "${BEFORE_SHA}" =~ ^0+$ ]] || ! git fetch -q --depth=1 origin "$BEFORE_SHA" 2>/dev/null; then
      decide true unknown-base
    fi
    touches_cluster_proxy < <(git diff --name-only "$BEFORE_SHA" HEAD) && decide true paths
    decide false none
    ;;
  *)
    decide false none
    ;;
esac
