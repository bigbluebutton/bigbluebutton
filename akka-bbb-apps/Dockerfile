# ./bbb-dev enable builds this stage (docker-bake.hcl, <target>-dev): the toolchain of the
# build image, which builds and runs the checkout mounted in /src. It copies no source, so a
# source change does not rebuild it.
FROM bbb-sbt AS dev
COPY --from=watchexec /watchexec /usr/local/bin/watchexec
RUN mkdir -p /usr/share/bigbluebutton/html5-client/private/config /etc/bigbluebutton \
    && echo 'include "/usr/share/bbb-apps-akka/conf/application.conf"' > /etc/bigbluebutton/bbb-apps-akka.conf
ENV INTERFACE=0.0.0.0 \
    BBB_LOG_FILE_APPENDER=STDOUT
# Publishes bbb-common-message, a library that akka-bbb-apps gets from the local repository, when
# its source or build definition changed, then runs akka-bbb-apps with sbt
COPY --chmod=755 <<'EOF' /usr/local/bin/bbb-akka-dev
#!/bin/sh
set -eu
sed s/HTML5_CLIENT_VERSION/0/ /src/html5-config/settings.yml > /usr/share/bigbluebutton/html5-client/private/config/settings.yml
stamp=$(getent passwd "$(id -u)" | cut -d: -f6)/.ivy2/.bbb-published-bbb-common-message
cd /src/bbb-common-message
# the names and contents of its sources and build definition, without the build output
sum=$(find src build.sbt project -path project/target -prune -o -path project/project -prune -o \
  -type f -exec sha1sum {} + | sort | sha1sum)
if [ "$sum" != "$(cat "$stamp" 2>/dev/null)" ]; then
  sbt publishLocal
  mkdir -p "${stamp%/*}"
  echo "$sum" >"$stamp"
fi
cd /src/akka-bbb-apps
exec sbt ~reStart
EOF
WORKDIR /src/akka-bbb-apps
# sbt compiles and restarts akka-bbb-apps on every change of its source, but only warns about a
# change of its build definition: that restarts the script, as does a change of bbb-common-message
CMD ["watchexec", "--shell=none", "--restart", "--watch", "/src/bbb-common-message", \
     "--watch", "/src/akka-bbb-apps/build.sbt", "--watch", "/src/akka-bbb-apps/project", \
     "--exts", "scala,java,sbt,properties", \
     "--ignore", "**/target/**", "--ignore", "**/project/project/**", "--", "bbb-akka-dev"]
HEALTHCHECK --start-period=30m --start-interval=2s --interval=15s CMD ["curl", "-fsS", "-o", "/dev/null", "http://127.0.0.1:8901/healthz"]

FROM bbb-common-message AS build

WORKDIR /bbb-apps-akka

COPY . .

RUN --mount=type=cache,target=/home/sbtuser/.cache,sharing=locked \
    --mount=type=cache,target=/home/sbtuser/.sbt/boot,sharing=locked \
    sbt stage

FROM java-base

WORKDIR /usr/share/bbb-apps-akka

COPY --from=build --chmod=755 /bbb-apps-akka/target/universal/stage .
COPY --from=html5-config settings.yml /usr/share/bigbluebutton/html5-client/private/config/settings.yml
# The client build id, as the html5 image stamps it
ARG CLIENT_BUILD=0
RUN sed -i "s/HTML5_CLIENT_VERSION/${CLIENT_BUILD}/" /usr/share/bigbluebutton/html5-client/private/config/settings.yml

# The start script reads /etc/bigbluebutton/bbb-apps-akka.conf, which must exist; the image's file only includes upstream's defaults
RUN mkdir -p /etc/bigbluebutton \
    && echo 'include "/usr/share/bbb-apps-akka/conf/application.conf"' > /etc/bigbluebutton/bbb-apps-akka.conf

# Listen on all interfaces instead of 127.0.0.1 (http.interface in conf/application.conf); log to stdout only
ENV INTERFACE=0.0.0.0 \
    BBB_LOG_FILE_APPENDER=STDOUT

USER 998:998

EXPOSE 8901

HEALTHCHECK CMD ["curl", "-fsS", "-o", "/dev/null", "http://127.0.0.1:8901/healthz"]

ENTRYPOINT ["bin/bbb-apps-akka"]
