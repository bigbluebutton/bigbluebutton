# Hasura engine, CLI and migration entrypoint from the BigBlueButton fork release, checked by SHA-256
FROM ubuntu:24.04@sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b AS engine

ARG TARGETARCH
ARG HASURA_BBB_TAG=v2.50.7-bbb.5
ARG HASURA_BBB_BASE_URL=https://github.com/bigbluebutton/hasura-graphql-engine/releases/download
ARG HASURA_BBB_SOURCE_BASE_URL=https://raw.githubusercontent.com/bigbluebutton/hasura-graphql-engine
ARG HASURA_BBB_SHA256_AMD64=895f88558bf4e7be8c9a81b01268a18300dfab5097d356ea6c96982ca4e138bb
ARG HASURA_BBB_SHA256_ARM64=e632387c0eeae3c59e4cd4485df3f17277376beab82017fc2e6efbcd9713f118
ARG HASURA_CLI_SHA256_AMD64=51c92a598ad6be6c2dc93d17953593cabcbecc795648d6b246b392357fd0d769
ARG HASURA_CLI_SHA256_ARM64=11815d12e860dd5c032c84c54478f68dd6062f401ef3e486d51c3ab35979c049
ARG HASURA_ENTRYPOINT_SHA256=821e6f75413264609335d80614d45aea640d5c4a4d4af1c2e4677581b1593776

RUN apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/* \
 && case "$TARGETARCH" in \
      amd64) engine_sha256="$HASURA_BBB_SHA256_AMD64"; cli_sha256="$HASURA_CLI_SHA256_AMD64" ;; \
      arm64) engine_sha256="$HASURA_BBB_SHA256_ARM64"; cli_sha256="$HASURA_CLI_SHA256_ARM64" ;; \
      *) echo "Unsupported architecture: $TARGETARCH" >&2; exit 1 ;; \
    esac \
 && curl -fsSL --retry 5 --retry-delay 10 --retry-all-errors \
      -o /graphql-engine \
      "$HASURA_BBB_BASE_URL/$HASURA_BBB_TAG/hasura-graphql-engine-noble-$TARGETARCH" \
 && curl -fsSL --retry 5 --retry-delay 10 --retry-all-errors \
      -o /hasura-cli \
      "$HASURA_BBB_BASE_URL/$HASURA_BBB_TAG/hasura-cli-linux-$TARGETARCH" \
 && curl -fsSL --retry 5 --retry-delay 10 --retry-all-errors \
      -o /docker-entrypoint.sh \
      "$HASURA_BBB_SOURCE_BASE_URL/$HASURA_BBB_TAG/packaging/cli-migrations/v3/docker-entrypoint.sh" \
 && echo "$engine_sha256  /graphql-engine" | sha256sum -c - \
 && echo "$cli_sha256  /hasura-cli" | sha256sum -c - \
 && echo "$HASURA_ENTRYPOINT_SHA256  /docker-entrypoint.sh" | sha256sum -c - \
 && chmod 0755 /graphql-engine /hasura-cli /docker-entrypoint.sh

FROM ubuntu:24.04@sha256:562111b88caa79c71391c0c4d3c2114a7d5c35915c20561fd893cb1e07929e6b AS production

# Libraries of the engine as in opts-noble.sh; netcat for Hasura's entrypoint; netbase for
# /etc/protocols, without which the engine makes no outbound HTTP call (the auth hook)
RUN apt-get update && apt-get install -y --no-install-recommends libpq5 libkrb5-3 libnuma1 libodbc2 netcat-openbsd \
        netbase ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd -g 998 bigbluebutton && useradd -u 998 -g 998 -m bigbluebutton

# Hasura's entrypoint applies the metadata before it starts the engine
COPY --from=engine /graphql-engine /hasura-cli /docker-entrypoint.sh /usr/bin/
COPY bbb_schema.sql /usr/share/bbb-graphql-server/
COPY metadata /usr/share/bbb-graphql-server/metadata

# Defaults of build/packages-template/bbb-graphql-server/hasura-config.env and the systemd unit
ENV HGE_BINARY=graphql-engine \
    HASURA_GRAPHQL_SHOW_UPDATE_NOTIFICATION=false \
    HASURA_GRAPHQL_METADATA_DIR=/usr/share/bbb-graphql-server/metadata \
    HASURA_GRAPHQL_SERVER_PORT=8085 \
    HASURA_GRAPHQL_DATABASE_URL=postgres://hasura_app:hasura_app@127.0.0.1:5432/hasura_app \
    HASURA_GRAPHQL_BBB_DATABASE_URL=postgres://bbb_hasura:bbb_hasura@127.0.0.1:5432/bbb_graphql \
    HASURA_GRAPHQL_LOG_LEVEL=warn \
    HASURA_GRAPHQL_ENABLE_CONSOLE=false \
    HASURA_GRAPHQL_LIVE_QUERIES_MULTIPLEXED_REFETCH_INTERVAL=333 \
    HASURA_GRAPHQL_LIVE_QUERIES_MULTIPLEXED_BATCH_SIZE=1000 \
    HASURA_GRAPHQL_STREAMING_QUERIES_MULTIPLEXED_REFETCH_INTERVAL=150 \
    HASURA_GRAPHQL_STREAMING_QUERIES_MULTIPLEXED_BATCH_SIZE=1000 \
    HASURA_GRAPHQL_ENABLE_TELEMETRY=false \
    HASURA_GRAPHQL_WEBSOCKET_KEEPALIVE=10 \
    HASURA_GRAPHQL_WEBSOCKET_QUEUE_SIZE=10000 \
    HASURA_GRAPHQL_AUTH_HOOK=http://127.0.0.1:8901/userInfo \
    HASURA_BBB_GRAPHQL_ACTIONS_ADAPTER_URL=http://127.0.0.1:8093

USER bigbluebutton
EXPOSE 8085
HEALTHCHECK CMD nc -z 127.0.0.1 8085 || exit 1
ENTRYPOINT ["docker-entrypoint.sh"]
CMD ["graphql-engine", "serve"]

# ./bbb-dev enable builds this stage (docker-bake.hcl, <target>-dev): the production image
# running the checkout mounted from docker/compose/dev/
FROM production AS dev
COPY --from=watchexec /watchexec /usr/local/bin/watchexec
# Hasura applies the metadata mounted from the checkout when it starts, so it starts again on
# every change of it
ENTRYPOINT []
CMD ["watchexec", "--shell=none", "--restart", "--watch", "/usr/share/bbb-graphql-server/metadata", "--", "docker-entrypoint.sh", "graphql-engine", "serve"]
HEALTHCHECK --start-period=30m --start-interval=2s --interval=15s CMD ["nc", "-z", "127.0.0.1", "8085"]

FROM production
