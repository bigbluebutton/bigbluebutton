FROM golang:1.27.3-alpine@sha256:fa3d596898d9f126af7c01d14ee7597bab3f39cccf392ef36b69fe77cd681f18 AS toolchain

# The source at the tag the package builds, cloned by the same script (build/get_external_dependencies.sh)
# hadolint ignore=DL3018
RUN apk add --no-cache git
WORKDIR /src

# ./bbb-dev enable builds this stage (docker-bake.hcl, <target>-dev): the
# toolchain; the source is mounted from the checkout
FROM toolchain AS dev
COPY --from=watchexec /watchexec /usr/local/bin/watchexec
WORKDIR /src/bbb-webrtc-recorder
# runs the checkout, and again after every change of it. Not by .gitignore, whose pattern for the
# binary may match cmd/bbb-webrtc-recorder/. It listens on no port: no healthcheck.
CMD ["watchexec", "--shell=none", "--restart", "--no-vcs-ignore", "--exts", "go,mod,sum,yml", "--", "go", "run", "./cmd/bbb-webrtc-recorder"]

FROM toolchain AS build
RUN --mount=type=bind,from=placeholders,source=bbb-webrtc-recorder.placeholder.sh,target=/placeholder.sh \
    sh /placeholder.sh
WORKDIR /src/bbb-webrtc-recorder
# VERSION holds "<version> <release>"
RUN --mount=type=cache,target=/root/.cache/go-build --mount=type=cache,target=/go/pkg/mod \
    CGO_ENABLED=0 go build -o /bbb-webrtc-recorder \
    -ldflags="-X 'github.com/bigbluebutton/bbb-webrtc-recorder/internal.AppVersion=v$(tr ' ' - < VERSION)'" \
    ./cmd/bbb-webrtc-recorder

FROM alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf

RUN addgroup -S -g 998 bigbluebutton && adduser -S -u 998 -G bigbluebutton bigbluebutton \
 && install -d -m 0700 -o bigbluebutton -g bigbluebutton /var/lib/bbb-webrtc-recorder
COPY --from=build /bbb-webrtc-recorder /usr/bin/bbb-webrtc-recorder
# A file at /etc/bigbluebutton/bbb-webrtc-recorder.yml replaces this one; BBBRECORDER_* env variables override both
COPY --from=build /src/bbb-webrtc-recorder/config/bbb-webrtc-recorder.yml /etc/bbb-webrtc-recorder/bbb-webrtc-recorder.yml

USER 998:998
ENTRYPOINT ["/usr/bin/bbb-webrtc-recorder"]
