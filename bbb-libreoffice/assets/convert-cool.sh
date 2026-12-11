#!/bin/bash
set -e
set -u
PATH="/bin/:/usr/bin/"
# Track the time already spent against bbb-web's conversion timeout.
SECONDS=0

# This is a sample script - adjust it per your need, to use Collabora online.
# 1 - setup a server with Collabora Online (CODE)
#   You can run it with
#      docker run -t -d -p 127.0.0.1:9980:9980 -e "domain=<your-dot-escaped-domain>" \
#         -e "username=admin" -e "password=S3cRet" --restart always collabora/code
#   See https://sdk.collaboraonline.com/docs/installation/CODE_Docker_image.html
#   Or you can use an existing setup you have.
# 2 - replace the HOST information below with your server host, or set COOL_URL
#   (e.g. http://office-conversion:9980) in the environment

HOST=127.0.0.1
COOL_URL="${COOL_URL:-https://$HOST:9980}"

# Set this to "-k" to allow it to work in a test environment, ie with a self signed
# certificate
UNSECURE=

# This script receives up to five params
# Param 1: Input office file path (e.g. "/tmp/test.odt")
# Param 2: Output pdf file path (e.g. "/tmp/test.pdf")
# Param 3: Destination Format (pdf default)
# Param 4: Timeout (secs) (optional)
# Param 5: Speaker notes output directory (optional, PDF output only)

if (( $# == 0 )); then
	echo "Missing parameter 1 (Input office file path)";
	exit 1
elif (( $# == 1 )); then
	echo "Missing parameter 2 (Output pdf file path)";
	exit 1
fi;


source="$1"
dest="$2"

# If output format is missing, define PDF
convertTo="${3:-pdf}"

# If timeout is missing, define 60
timeoutSecs="${4:-60}"
# Truncate timeout to max 3 digits (as expected by sudoers)
timeoutSecs="${timeoutSecs:0:3}"

speakerNotesDest="${5:-}"
speakerNotesSocket="${SPEAKER_NOTES_SOCKET:-}"

# Produce the PDF and notes in the same run so their visible page numbers agree.
# Leave time for Collabora if the isolated converter is unavailable or fails.
if [[ "$convertTo" == pdf && -n "$speakerNotesDest" && -S "$speakerNotesSocket" ]]; then
	workDir="$(mktemp -d)"
	trap 'rm -rf "$workDir"' EXIT
	runBudget=$(( 10#$timeoutSecs - SECONDS - 2 ))
	notesDeadline=$(( 10#$timeoutSecs / 2 ))
	if (( runBudget > 0 )); then
		if curl -fsS --max-time "$runBudget" --unix-socket "$speakerNotesSocket" \
			-H "Conversion-Timeout: $runBudget" -H "Notes-Deadline: $notesDeadline" \
			--data-binary "@$source" -o "$workDir/result.tar" http://localhost/ && \
			tar --extract --file "$workDir/result.tar" --directory "$workDir" \
				--no-same-owner --no-same-permissions && [[ -s "$workDir/file.pdf" ]]; then
			cp "$workDir/file.pdf" "${dest}.part"
			mv "${dest}.part" "$dest"
			if [[ -f "$workDir/speakernotes/.complete" ]]; then
				rm "$workDir/speakernotes/.complete"
				mkdir -p "$speakerNotesDest" && cp -r "$workDir/speakernotes/." "$speakerNotesDest/" || rm -rf "$speakerNotesDest"
			fi
			exit 0
		fi
	fi
	rm -rf "$workDir"
	timeoutSecs=$(( 10#$timeoutSecs - SECONDS - 2 ))
	if (( timeoutSecs < 10 )); then
		echo "Not enough time left for the plain conversion"
		exit 1
	fi
fi

# The PDF becomes the output file only when the conversion succeeded.
tmp="${dest}.part"
trap 'rm -f "${tmp}"' EXIT
timeout $(printf %03d $timeoutSecs)s curl -fsS $UNSECURE -F "data=@${source}" -o "${tmp}" "${COOL_URL}/cool/convert-to/$convertTo"
mv "${tmp}" "${dest}"

exit 0
