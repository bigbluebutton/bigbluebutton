#!/bin/sh
# bbb-web's coverage on a packaged BigBlueButton server (the suite's Tier 2),
# measured as on Tier 1 (env/tier1/coverage.sh): bbb-web runs with JaCoCo's
# agent while the suite runs, and the report is built from the class files
# of the build that ran. The nightly api-conformance-full-install job uses
# it, and api-conformance-coverage merges its data with Tier 1's.
#
#   coverage.sh fetch DIR    fetch JaCoCo's agent and command line into DIR
#   coverage.sh enable       restart bbb-web with the agent, from
#                            /opt/jacoco (fetch it there first), through a
#                            systemd drop-in; the data goes to
#                            /var/bigbluebutton/coverage/bbb-web.exec. A
#                            bbb-web that doesn't answer with the agent is
#                            started again without it, and enable fails
#   coverage.sh save DIR     stop bbb-web, so the agent writes what it has;
#                            copy the data to DIR/bbb-web.exec; start
#                            bbb-web again
#   coverage.sh disable      remove the drop-in and restart bbb-web without
#                            the agent; the data stays
#   coverage.sh report DIR WEB EXEC...
#                            merge the data files into DIR/bbb-web.exec and
#                            write jacoco.xml, jacoco.csv and html/ to DIR,
#                            from the class files under WEB (the server's
#                            /usr/share/bbb-web, or the same directory of
#                            the bbb-web deb that ran, unpacked) and the
#                            repository's sources; JACOCO names the
#                            directory fetch filled (default /opt/jacoco)
#
# enable, save and disable run on the server, as root. A profile switch
# (profile.sh) restarts bbb-web with the agent still on, and the data
# carries over, as on Tier 1.
set -eu

here=$(cd "$(dirname "$0")" && pwd)
repo=$(cd "$here/../../../.." && pwd)
jacoco=/opt/jacoco
data_dir=/var/bigbluebutton/coverage
data=$data_dir/bbb-web.exec
dropin=/etc/systemd/system/bbb-web.service.d/90-bbb-conform-coverage.conf

# JaCoCo's version and sums, as in env/images/Dockerfile (Tier 1's): keep
# them in step, or the two tiers' data won't merge.
version=0.8.13
agent_sum=47e700ccb0fdb9e27c5241353f8161938f4e53c3561dd35e063c5fe88dc3349b
cli_sum=8f748683833d4dc4d72cea5d6b43f49344687b831e0582c97bcb9b984e3de0a3

# fetch FILE PATH: from Maven Central, then from Google's mirror of it,
# which CI runners reach when Central refuses them.
fetch_one() {
	for maven in https://repo1.maven.org/maven2 https://maven-central.storage-download.googleapis.com/maven2; do
		curl -fsSL --retry 3 --retry-max-time 60 -o "$1" "$maven/$2" && return 0
		echo "fetch: $maven/$2 failed" >&2
	done
	return 1
}

# bbb-web's API URL, which answers once it has started.
api_url() {
	# shellcheck disable=SC1091 # the server's own file
	. /etc/default/bbb-web 2>/dev/null || true
	echo "http://${LISTEN_ADDRESS:-127.0.0.1}:${LISTEN_PORT:-8090}/bigbluebutton/api"
}

# wait_web OLD_PID: until a bbb-web other than OLD_PID answers, as
# profile-remote.sh waits.
wait_web() {
	url=$(api_url)
	waited=0
	while :; do
		pid=$(systemctl show -p MainPID --value bbb-web)
		if [ "$pid" != 0 ] && [ "$pid" != "$1" ] && curl -fsS -m 5 "$url" 2>/dev/null | grep -q '<response>'; then
			return 0
		fi
		if [ "$waited" -ge 300 ]; then
			echo "bbb-web didn't answer at $url within 300s of its start" >&2
			journalctl -u bbb-web -n 30 --no-pager >&2 || true
			exit 1
		fi
		sleep 2
		waited=$((waited + 2))
	done
}

restart_web() {
	old=$(systemctl show -p MainPID --value bbb-web)
	systemctl restart bbb-web
	wait_web "$old"
}

# without_agent: remove the drop-in and restart bbb-web without the agent.
without_agent() {
	rm -f "$dropin"
	systemctl daemon-reload
	restart_web
}

# The JAVA_TOOL_OPTIONS bbb-web's unit sets without the drop-in, which the
# drop-in keeps (the package sets -XX:-UseBASE64Intrinsics). systemd quotes
# an assignment that holds a space; xargs undoes the quotes.
unit_tool_options() {
	systemctl show -p Environment --value bbb-web | xargs -n 1 printf '%s\n' |
		sed -n 's/^JAVA_TOOL_OPTIONS=//p'
}

case ${1:-} in
fetch)
	dir=${2:?usage: coverage.sh fetch DIR}
	mkdir -p "$dir"
	tmp=$(mktemp -d)
	trap 'rm -rf "$tmp"' EXIT
	fetch_one "$tmp/jacocoagent.jar" "org/jacoco/org.jacoco.agent/$version/org.jacoco.agent-$version-runtime.jar"
	fetch_one "$tmp/jacococli.jar" "org/jacoco/org.jacoco.cli/$version/org.jacoco.cli-$version-nodeps.jar"
	(cd "$tmp" && printf '%s  %s\n' "$agent_sum" jacocoagent.jar "$cli_sum" jacococli.jar | sha256sum -c --quiet -)
	chmod 644 "$tmp/jacocoagent.jar" "$tmp/jacococli.jar"
	mv "$tmp/jacocoagent.jar" "$tmp/jacococli.jar" "$dir/"
	echo "JaCoCo $version in $dir"
	;;
enable)
	if [ ! -f "$jacoco/jacocoagent.jar" ]; then
		echo "no agent in $jacoco: run coverage.sh fetch $jacoco first" >&2
		exit 1
	fi
	mkdir -p "$data_dir"
	chown bigbluebutton:bigbluebutton "$data_dir"
	# The unit's own options, read without an older drop-in of ours.
	rm -f "$dropin"
	systemctl daemon-reload
	options=$(unit_tool_options)
	agent="-javaagent:$jacoco/jacocoagent.jar=destfile=$data,append=true,includes=org.bigbluebutton.*"
	mkdir -p "$(dirname "$dropin")"
	# The agent writes as the JVM exits: give a stop the time to finish
	# (the unit allows 5s). A % is doubled for systemd.
	printf '[Service]\nEnvironment="JAVA_TOOL_OPTIONS=%s"\nTimeoutStopSec=60\n' \
		"$(printf '%s' "${options:+$options }$agent" | sed 's/%/%%/g')" >"$dropin"
	systemctl daemon-reload
	# A bbb-web that doesn't answer with the agent goes back to running
	# without it, for the suite to run without coverage.
	answered=no
	trap '[ "$answered" = yes ] || { echo "starting bbb-web again without the agent" >&2; without_agent; }' EXIT
	restart_web
	answered=yes
	# An EnvironmentFile that sets JAVA_TOOL_OPTIONS would win over the
	# drop-in: check the process that runs.
	pid=$(systemctl show -p MainPID --value bbb-web)
	if ! tr '\0' '\n' <"/proc/$pid/environ" | grep -q '^JAVA_TOOL_OPTIONS=.*jacocoagent'; then
		echo "bbb-web started without the agent: does an EnvironmentFile of bbb-web.service set JAVA_TOOL_OPTIONS?" >&2
		exit 1
	fi
	echo "bbb-web runs with JaCoCo's agent; data in $data"
	;;
save)
	out=${2:?usage: coverage.sh save DIR}
	mkdir -p "$out"
	trap 'old=$(systemctl show -p MainPID --value bbb-web); systemctl start bbb-web; wait_web "$old"' EXIT
	systemctl stop bbb-web
	if [ ! -s "$data" ]; then
		echo "no coverage data in $data: run coverage.sh enable, then the suite" >&2
		exit 1
	fi
	cp "$data" "$out/bbb-web.exec"
	# For the user sudo ran this for, so the job can read and upload it.
	if [ -n "${SUDO_UID:-}" ]; then
		chown "$SUDO_UID:${SUDO_GID:-$SUDO_UID}" "$out/bbb-web.exec"
	fi
	echo "coverage data in $out/bbb-web.exec"
	;;
disable)
	without_agent
	echo "bbb-web runs without the agent; the data stays in $data"
	;;
report)
	[ "$#" -ge 4 ] || {
		echo "usage: coverage.sh report DIR WEB EXEC..." >&2
		exit 2
	}
	out=$2
	web=$3
	shift 3
	cli=${JACOCO:-$jacoco}/jacococli.jar
	if [ ! -f "$cli" ]; then
		echo "no $cli: run coverage.sh fetch DIR and set JACOCO=DIR" >&2
		exit 1
	fi
	lib=$web/WEB-INF/lib
	jars=$(find "$lib" -maxdepth 1 -name 'bbb-common-web-*.jar' 2>/dev/null)
	if [ -z "$jars" ] || [ "$(printf '%s\n' "$jars" | wc -l)" -ne 1 ]; then
		echo "expected one bbb-common-web jar in $lib" >&2
		exit 1
	fi
	mkdir -p "$out"
	# A report that fails leaves none behind, to be taken for this one.
	drop_reports() {
		rm -rf "$out/html" "$out/jacoco.xml" "$out/jacoco.csv" "$out/bbb-web.exec"
	}
	merged=$(mktemp)
	log=$(mktemp)
	trap 'rm -f "$merged" "$log"' EXIT
	# The data is read before the reports go: DIR/bbb-web.exec, which save
	# writes, can be among it.
	if ! java -jar "$cli" merge "$@" --destfile "$merged" >/dev/null; then
		drop_reports
		exit 1
	fi
	drop_reports
	b=$repo/bigbluebutton-web
	c=$repo/bbb-common-web
	if ! java -jar "$cli" report "$merged" --name bbb-web \
		--classfiles "$web/WEB-INF/classes" --classfiles "$jars" \
		--sourcefiles "$b/grails-app/controllers" --sourcefiles "$b/grails-app/services" \
		--sourcefiles "$b/grails-app/init" --sourcefiles "$b/src/main/groovy" \
		--sourcefiles "$c/src/main/java" --sourcefiles "$c/src/main/scala" \
		--xml "$out/jacoco.xml" --csv "$out/jacoco.csv" --html "$out/html" >"$log" 2>&1; then
		cat "$log" >&2
		drop_reports
		exit 1
	fi
	# Data another build of bbb-web recorded describes other classes.
	if grep -q 'does not match' "$log"; then
		cat "$log" >&2
		drop_reports
		echo "some of the coverage data comes from another build of bbb-web than the class files in $web" >&2
		exit 1
	fi
	cp "$merged" "$out/bbb-web.exec"
	echo "coverage report in $out (jacoco.xml, jacoco.csv, html/index.html; the merged data in bbb-web.exec)"
	;;
*)
	echo "usage: coverage.sh fetch DIR | enable | save DIR | disable | report DIR WEB EXEC..." >&2
	exit 2
	;;
esac
