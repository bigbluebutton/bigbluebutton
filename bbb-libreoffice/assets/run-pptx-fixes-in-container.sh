#!/bin/sh
set -eu

pipeName="bbb_uno_$$"
profileDir="/tmp/lo-profile-$$"
logFile="/tmp/soffice-$$.log"
sofficePid=""

cleanup() {
  if [ -n "${sofficePid}" ]; then
    kill "${sofficePid}" 2>/dev/null || true
    wait "${sofficePid}" 2>/dev/null || true
  fi

  rm -rf "${profileDir}"
  rm -f "${logFile}"
}

trap cleanup EXIT
trap 'exit 124' HUP INT TERM

mkdir -p "${profileDir}"

/usr/bin/soffice \
  "-env:UserInstallation=file://${profileDir}" \
  --headless \
  --nologo \
  --nodefault \
  --nofirststartwizard \
  --norestore \
  "--accept=pipe,name=${pipeName};urp;StarOffice.ComponentContext" \
  >"${logFile}" 2>&1 &

sofficePid=$!

# Add any of these options below when needed:
# --skip-bullet-normalization
# --skip-asian-western-spacing-fix
# --skip-autofit-relayout
python="$(dirname "$(readlink -f /usr/bin/soffice)")/python"
if ! "${python}" \
    /data/convert_pptx_with_bullet_and_autofit_fixes.py \
    "${pipeName}" \
    /data/file.pptx \
    /data/file.pdf \
    --connect-timeout 30; then
  cat "${logFile}" >&2 || true
  echo "PPTX fixes failed, converting without them" >&2
  kill "${sofficePid}" 2>/dev/null || true
  wait "${sofficePid}" 2>/dev/null || true
  sofficePid=""
  rm -f /data/file.pdf
  /usr/bin/soffice -env:UserInstallation=file:///tmp/ --convert-to pdf --outdir /data /data/file.pptx
fi
