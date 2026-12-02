# watchexec (https://github.com/watchexec/watchexec) for the dev stages: it runs a service and
# restarts it when its source changes. A static binary at /watchexec, for glibc and musl images.
FROM alpine:3.24.4@sha256:f59abe656b692d901e184be3445e084786602108599d2a51d229c0f5a48c71bf AS download
ARG TARGETARCH
ARG VERSION=2.8.0
RUN case "$TARGETARCH" in \
      amd64) arch=x86_64 sum=35ea667cbe4bc96c23ba2a1f46c94c46bc385b67165e3bf621c0e7e4959aa99b ;; \
      arm64) arch=aarch64 sum=3961878b21e3c1729279322f4007dd5bbf0032110fbcb5e7b983946a9ceb3bf6 ;; \
      *) echo "no watchexec for $TARGETARCH" >&2; exit 1 ;; \
    esac \
    && wget -qO /w.tar.xz "https://github.com/watchexec/watchexec/releases/download/v$VERSION/watchexec-$VERSION-$arch-unknown-linux-musl.tar.xz" \
    && echo "$sum  /w.tar.xz" | sha256sum -c - \
    && tar -xJf /w.tar.xz -C / --strip-components=1 "watchexec-$VERSION-$arch-unknown-linux-musl/watchexec"

FROM scratch
COPY --from=download /watchexec /watchexec
