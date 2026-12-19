#!/bin/bash -xe

cd "$(dirname "$0")/.."

# get the list of stuff that needs to be downloaded from
# .gitlab-ci.yml, so we don't need to maintain it in two places.
DEPENDENCIES=$(python3 -c 'import yaml; print(" ".join(yaml.load(open(".gitlab-ci.yml"), Loader=yaml.SafeLoader)["get_external_dependencies"]["artifacts"]["paths"]))')

# With no package arguments, fetch everything for the shared build stage.
# Otherwise use the same source directories as setup-inside-docker.sh.
source build/package-names.inc.sh
needs_dependency() {
    local dependency=$1 package dir
    shift
    if (( $# == 0 )); then return 0; fi
    for package in "$@"; do
        for dir in ${DEBNAME_TO_SOURCEDIR[$package]:-$package}; do
            if [[ "$dir" == "$dependency" || "$dir" == "$dependency/"* ]]; then
                return 0
            fi
        done
    done
    return 1
}

downloads=()
pids=()
for DEPENDENCY in $DEPENDENCIES; do
    needs_dependency "$DEPENDENCY" "$@" || continue
    downloads+=("$DEPENDENCY")
    DOWNLOAD_COMMAND_FILE="${DEPENDENCY}.placeholder.sh"
    echo "getting component ${DOWNLOAD_COMMAND_FILE}..."
    bash -xe "$DOWNLOAD_COMMAND_FILE" &
    pids+=("$!")
done

set +x

# A failed download can leave a directory behind. Check each process too.
failed=0
for i in "${!pids[@]}"; do
    wait "${pids[i]}" || {
        printf 'Failed to download %s (exit code %d)\n' "${downloads[i]}" "$?" >&2
        failed=1
    }
done
if (( failed )); then exit 1; fi

echo "downloaded external dependencies:"
for DEPENDENCY in "${downloads[@]}"; do
    du --summarize -h "$DEPENDENCY"
done
