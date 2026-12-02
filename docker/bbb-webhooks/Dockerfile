FROM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS build

COPY --from=mikefarah/yq:4.53.2@sha256:0cb4a78491b6e62ee8a9bf4fbeacbd15b5013d19bc420591b05383a696315e60 /usr/bin/yq /usr/local/bin/yq
# The source at the tag the package builds, cloned by the same script (build/get_external_dependencies.sh)
# hadolint ignore=DL3018
RUN apk add --no-cache git
WORKDIR /usr/local/bigbluebutton
RUN --mount=type=bind,from=placeholders,source=bbb-webhooks.placeholder.sh,target=/placeholder.sh \
    sh /placeholder.sh && rm -rf bbb-webhooks/.git
WORKDIR /usr/local/bigbluebutton/bbb-webhooks
# The package's defaults (after-install.sh) without domain and secret, plus: listen on all interfaces
RUN --mount=type=cache,target=/root/.npm npm ci --omit=dev && yq '.bbb.auth2_0 = true | .modules."../out/webhooks/index.js".config.getRaw = false \
    | .modules."../out/webhooks/index.js".config.api.bind = "0.0.0.0"' config/default.example.yml > config/default.yml

FROM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS production

RUN addgroup -S -g 998 bigbluebutton && adduser -S -u 998 -G bigbluebutton bigbluebutton
COPY --from=build /usr/local/bigbluebutton/bbb-webhooks /usr/local/bigbluebutton/bbb-webhooks
WORKDIR /usr/local/bigbluebutton/bbb-webhooks

# Overrides go to /etc/bigbluebutton/bbb-webhooks/production.yml, as on bare metal (the app sets NODE_CONFIG_DIR itself)
ENV NODE_ENV=production
USER 998:998
EXPOSE 3005
CMD ["node", "app.js"]
HEALTHCHECK CMD ["wget", "-q", "--spider", "http://127.0.0.1:3005/bigbluebutton/api/hooks/ping"]

# ./bbb-dev enable builds this stage (docker-bake.hcl, <target>-dev): the production image
# running the checkout mounted from docker/compose/dev/
FROM production AS dev
COPY --from=watchexec /watchexec /usr/local/bin/watchexec
# it reads config/ of the working directory, the image's; the checkout is mounted in dev/
CMD ["watchexec", "--shell=none", "--restart", "--no-vcs-ignore", "--watch", "dev", "--exts", "js,json,yml", "--ignore", "dev/node_modules/**", "--", "node", "dev/app.js"]
HEALTHCHECK --start-period=30m --start-interval=2s --interval=15s CMD ["wget", "-q", "--spider", "http://127.0.0.1:3005/bigbluebutton/api/hooks/ping"]

FROM production
