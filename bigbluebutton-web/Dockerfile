# Build steps as in build/packages-template/bbb-web/build.sh
FROM bbb-common-web AS build

WORKDIR /bbb-web

COPY . .

RUN --mount=type=cache,target=/home/sbtuser/.gradle,sharing=locked \
    ./gradlew assemble

WORKDIR /bbb-web/pres-checker

RUN --mount=type=cache,target=/home/sbtuser/.gradle,sharing=locked \
    ../gradlew resolveDeps jar \
    && cp build/libs/bbb-pres-check-*.jar lib/

WORKDIR /dist

RUN jar -xf /bbb-web/build/libs/bigbluebutton-0.10.0.war

FROM java-base AS runtime

# Runtime dependencies from build/packages-template/bbb-web/opts-noble.sh that bbb-web calls
# (xpdf-utils is poppler-utils on noble; ghostscript and the magick coders are imagemagick's recommends).
# Versions come from the pinned base image's Ubuntu release.
# fonts-noto-cjk: bare metal gets it as a recommend of fonts-noto, needed for CJK slides.
# hadolint ignore=DL3008
RUN apt-get update \
    && apt-get install -y --no-install-recommends \
        imagemagick libmagickcore-6.q16-7-extra ghostscript poppler-utils potrace file \
        fonts-crosextra-carlito fonts-crosextra-caladea fonts-noto fonts-noto-cjk \
    && rm -rf /var/lib/apt/lists/*

# ./bbb-dev enable builds this stage (docker-bake.hcl, <target>-dev): the
# runtime above plus the JDK and sbt of the build image. It copies no source, so a source
# change does not rebuild it.
FROM runtime AS dev
COPY --from=bbb-sbt /opt/java/openjdk /opt/jdk
COPY --from=bbb-sbt /usr/share/sbt /usr/share/sbt
COPY --from=bbb-sbt --chown=998:998 /home/sbtuser /home/bigbluebutton
ENV JAVA_HOME=/opt/jdk PATH=/opt/jdk/bin:/usr/share/sbt/bin:$PATH
COPY --from=watchexec /watchexec /usr/local/bin/watchexec
# Builds bbb-web and its libraries from the checkout in /src and runs it as the image does. Build
# output goes to volumes (docker/compose/dev/web.yml). A library is published again only after a
# change of its source.
COPY --chmod=755 <<'EOF' /usr/local/bin/bbb-web-dev
#!/bin/sh
set -eu
ivy=$(getent passwd "$(id -u)" | cut -d: -f6)/.ivy2
mkdir -p "$ivy"
changed=''
for lib in bbb-common-message bbb-common-web; do
  stamp=$ivy/.bbb-published-$lib
  # the names and contents of its sources and build definition, without the build output
  sum=$(cd "/src/$lib" && find src build.sbt project -path project/target -prune -o \
    -path project/project -prune -o -type f -exec sha1sum {} + | sort | sha1sum)
  if [ -n "$changed" ] || [ "$sum" != "$(cat "$stamp" 2>/dev/null)" ]; then
    changed=1
    (cd "/src/$lib" && sbt update publish publishLocal)
    echo "$sum" >"$stamp"
  fi
done
cd /src/bigbluebutton-web
./gradlew assemble
# the build output is in volumes: without the jars of an earlier version
(cd pres-checker && rm -rf build/libs && find lib /usr/share/prescheck/lib -mindepth 1 -delete &&
  ../gradlew resolveDeps jar && cp build/libs/bbb-pres-check-*.jar lib/*.jar /usr/share/prescheck/lib/)
sed s/HTML5_CLIENT_VERSION/0/ /src/html5-config/settings.yml > /usr/share/bigbluebutton/html5-client/private/config/settings.yml
cd /usr/share/bbb-web
find . -mindepth 1 -maxdepth 1 ! -name run-in-systemd.sh -exec rm -rf {} +
jar -xf /src/bigbluebutton-web/build/libs/bigbluebutton-0.10.0.war
export MALLOC_ARENA_MAX=2 BBB_LOG_FILE_APPENDER=STDOUT JDK_JAVA_OPTIONS="-Xms384m -Xmx384m"
exec java -Dgrails.env=prod -Dserver.address=0.0.0.0 -Dserver.port=8090 -cp . \
  org.springframework.boot.loader.launch.WarLauncher
EOF
# the mount points of the build output volumes too, so that the volumes belong to bigbluebutton
RUN install -d -o 998 -g 998 /var/bigbluebutton /var/bigbluebutton/diagnostics \
        /usr/share/bbb-web /usr/share/prescheck/lib /usr/share/bigbluebutton/html5-client/private/config \
        /src/bbb-common-message/target /src/bbb-common-message/project/target \
        /src/bbb-common-message/project/project /src/bbb-common-message/.bsp \
        /src/bbb-common-web/target /src/bbb-common-web/project/target \
        /src/bbb-common-web/project/project /src/bbb-common-web/.bsp \
        /src/bigbluebutton-web/build /src/bigbluebutton-web/.gradle \
        /src/bigbluebutton-web/pres-checker/build /src/bigbluebutton-web/pres-checker/lib \
        /src/bigbluebutton-web/pres-checker/.gradle \
    && mkdir -p /usr/share/bbb-libreoffice-conversion /etc/bigbluebutton \
    # files of the checkout as links into its mounted directories: a mounted file would keep the
    # version from before git replaced it, such as on a branch switch
    && ln -sf /src/bigbluebutton-web/pres-checker/run.sh /usr/share/prescheck/prescheck.sh \
    && ln -sf /src/bigbluebutton-web/docker/run-in-systemd.sh /usr/share/bbb-web/run-in-systemd.sh \
    && ln -sf /src/bbb-libreoffice/assets/convert-cool.sh /usr/share/bbb-libreoffice-conversion/convert-cool.sh \
    && ln -sf /usr/share/bigbluebutton/blank/nopdfmark.ps /etc/bigbluebutton/nopdfmark.ps
USER 998:998
# runs it, and again after every change of the checkout, but not of the build output
CMD ["watchexec", "--shell=none", "--restart", "--watch", "/src/bbb-common-message", "--watch", "/src/bbb-common-web", \
     "--watch", "/src/bigbluebutton-web", "--ignore", "**/target/**", "--ignore", "**/project/project/**", \
     "--ignore", "**/.bsp/**", "--ignore", "**/build/**", "--ignore", "**/.gradle/**", \
     "--ignore", "**/pres-checker/lib/**", "--", "bbb-web-dev"]
HEALTHCHECK --start-period=30m --start-interval=2s --interval=15s CMD ["curl", "-fsS", "-o", "/dev/null", "http://127.0.0.1:8090/bigbluebutton/api"]

FROM runtime

WORKDIR /usr/share/bbb-web

COPY --from=build /dist .
COPY --from=build /bbb-web/pres-checker/lib /usr/share/prescheck/lib
COPY --from=build /bbb-web/pres-checker/run.sh /usr/share/prescheck/prescheck.sh
COPY ./docker/run-in-systemd.sh /usr/share/bbb-web/run-in-systemd.sh
# The sample client for Collabora Online, at its package path; presOfficeConversionExec chooses the script
COPY --from=libreoffice-assets --chmod=755 convert-cool.sh /usr/share/bbb-libreoffice-conversion/convert-cool.sh
COPY --from=slides / /usr/share/bigbluebutton/blank
# gs reads it when PdfPageDownscaler rewrites a page
COPY --from=slides nopdfmark.ps /etc/bigbluebutton/nopdfmark.ps
COPY --from=html5-config settings.yml /usr/share/bigbluebutton/html5-client/private/config/settings.yml
# The client build id, as the html5 image stamps it; /var/bigbluebutton is where bbb-web stores
# presentations and heap dumps
ARG CLIENT_BUILD=0
RUN sed -i "s/HTML5_CLIENT_VERSION/${CLIENT_BUILD}/" /usr/share/bigbluebutton/html5-client/private/config/settings.yml \
    && install -d -o 998 -g 998 /var/bigbluebutton /var/bigbluebutton/diagnostics

USER 998:998

EXPOSE 8090

HEALTHCHECK --start-period=120s CMD ["curl", "-fsS", "-o", "/dev/null", "http://127.0.0.1:8090/bigbluebutton/api"]

# As ExecStart in build/packages-template/bbb-web/bbb-web.service, listening on all interfaces;
# the heap settings are in an environment variable so that deployments can change them. Log to stdout only.
ENV MALLOC_ARENA_MAX=2 \
    BBB_LOG_FILE_APPENDER=STDOUT \
    JDK_JAVA_OPTIONS="-Xms384m -Xmx384m -XX:+HeapDumpOnOutOfMemoryError -XX:HeapDumpPath=/var/bigbluebutton/diagnostics"
ENTRYPOINT ["java", "-Dgrails.env=prod", "-Dserver.address=0.0.0.0", "-Dserver.port=8090", "-cp", ".", "org.springframework.boot.loader.launch.WarLauncher"]
