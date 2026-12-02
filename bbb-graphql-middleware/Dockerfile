# Go version from go.mod
FROM golang:1.27.3-alpine@sha256:fa3d596898d9f126af7c01d14ee7597bab3f39cccf392ef36b69fe77cd681f18 AS deps

WORKDIR /src
COPY go.mod go.sum ./
RUN go mod download

# ./bbb-dev enable builds this stage (docker-bake.hcl, <target>-dev):
# the dependencies; the source is mounted from the checkout
FROM deps AS dev
COPY --from=watchexec /watchexec /usr/local/bin/watchexec
ENV SERVER_HOST=0.0.0.0
# runs the checkout, and again after every change of it. Not by .gitignore, whose pattern for the
# binary also matches cmd/bbb-graphql-middleware/.
CMD ["watchexec", "--shell=none", "--restart", "--no-vcs-ignore", "--exts", "go,mod,sum,yml", "--", "go", "run", "cmd/bbb-graphql-middleware/main.go"]
# the first start compiles; 8378 is open once the Redis subscription is confirmed
HEALTHCHECK --start-period=30m --start-interval=2s --interval=15s CMD ["nc", "-z", "127.0.0.1", "8378"]

FROM deps AS build
COPY . .
RUN --mount=type=cache,target=/root/.cache/go-build CGO_ENABLED=0 go build -o bbb-graphql-middleware cmd/bbb-graphql-middleware/main.go

FROM scratch

COPY --from=build /src/bbb-graphql-middleware /usr/bin/bbb-graphql-middleware
COPY --from=build /src/config/config.yml /usr/share/bbb-graphql-middleware/config.yml
COPY --from=build /src/config/client-operation-names.txt /usr/share/bbb-graphql-middleware/client-operation-names.txt
# Static busybox for the healthcheck only: 8378 is open once the Redis subscription is confirmed
COPY --from=busybox:1.38.0-musl@sha256:ea2b9914a16a4ac1981994af97b318f7c7d4db76b580c56177f08bf76f4a0be8 /bin/busybox /usr/bin/busybox

# Listen on all interfaces; deployments mount /etc/bigbluebutton/bbb-graphql-middleware.yml
ENV SERVER_HOST=0.0.0.0
USER 998:998
EXPOSE 8378
HEALTHCHECK CMD ["/usr/bin/busybox", "nc", "-z", "127.0.0.1", "8378"]
ENTRYPOINT ["/usr/bin/bbb-graphql-middleware"]
