# Hasura engine, CLI, license file and migration entrypoint from the BigBlueButton fork release, downloaded
# and checked by hasura-graphql-engine.placeholder.sh, the script the package build runs
FROM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391 AS engine

ARG TARGETARCH

# The placeholder rejects an unsupported architecture before it downloads anything, and creates
# /hasura-graphql-engine only once every file passed its check
WORKDIR /
RUN --mount=type=bind,from=placeholders,source=hasura-graphql-engine.placeholder.sh,target=/placeholder.sh \
    apt-get update \
 && apt-get install -y --no-install-recommends ca-certificates curl \
 && rm -rf /var/lib/apt/lists/* \
 && sh /placeholder.sh "$TARGETARCH" \
 && cp "/hasura-graphql-engine/hasura-graphql-engine-noble-$TARGETARCH" /graphql-engine \
 && cp "/hasura-graphql-engine/hasura-cli-linux-$TARGETARCH" /hasura-cli \
 && cp /hasura-graphql-engine/docker-entrypoint.sh /hasura-graphql-engine/hasura-licenses.txt / \
 && rm -rf /hasura-graphql-engine

FROM ubuntu:24.04@sha256:168a88cc61bdd95c8f871e3903d4e0a525e340c2b28a70dadd6d1503ecc7c391

# Libraries of the engine as in opts-noble.sh; netcat for Hasura's entrypoint; netbase for
# /etc/protocols, without which the engine makes no outbound HTTP call (the auth hook)
RUN apt-get update && apt-get install -y --no-install-recommends libpq5 libkrb5-3 libnuma1 libodbc2 netcat-openbsd \
        netbase ca-certificates \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd -g 998 bigbluebutton && useradd -u 998 -g 998 -m bigbluebutton

# Hasura's entrypoint applies the metadata before it starts the engine
COPY --from=engine /graphql-engine /hasura-cli /docker-entrypoint.sh /usr/bin/
COPY --from=engine /hasura-licenses.txt /usr/share/bbb-graphql-server/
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
