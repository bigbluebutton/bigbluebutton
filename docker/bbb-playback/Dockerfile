FROM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS deps

# The source at the tag the package builds, cloned by the same script (build/get_external_dependencies.sh)
# hadolint ignore=DL3018
RUN apk add --no-cache git
WORKDIR /app
RUN --mount=type=bind,from=placeholders,source=bbb-playback.placeholder.sh,target=/placeholder.sh \
    sh /placeholder.sh
WORKDIR /app/bbb-playback
RUN --mount=type=cache,target=/root/.npm npm ci

# ./bbb-dev enable builds this stage (docker-bake.hcl, <target>-dev): the
# dependencies of the pinned version; the source is mounted from the checkout
FROM deps AS dev
COPY --from=watchexec /watchexec /usr/local/bin/watchexec
# node_modules is a volume that outlives the image: npm ci runs again when the lockfile or
# Node differs from what it was installed for
RUN { node -v; cat package-lock.json; } | sha1sum > node_modules/.bbb-lock
# runs the checkout, and again when package-lock.json changes; the dev server
# watches the source itself
CMD ["watchexec", "--shell=none", "--restart", "--watch", "package-lock.json", "--", \
     "sh", "-c", "s=$({ node -v; cat package-lock.json; } | sha1sum); [ \"$s\" = \"$(cat node_modules/.bbb-lock 2>/dev/null)\" ] || { npm ci && echo \"$s\" > node_modules/.bbb-lock; }; exec npm start"]
HEALTHCHECK --start-period=30m --start-interval=2s --interval=15s CMD ["wget", "-q", "-O", "/dev/null", "http://127.0.0.1:8080/playback/presentation/2.3/"]

FROM deps AS build
RUN npm run build && node -p "require('./package.json').version" > build/bbb-playback-version

FROM nginxinc/nginx-unprivileged:1.30.6-alpine@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03

COPY --from=build /app/bbb-playback/build /var/bigbluebutton/playback/presentation/2.3
COPY --from=build /app/bbb-playback/playback.nginx /usr/share/bigbluebutton/nginx/
COPY default.conf /etc/nginx/conf.d/default.conf

HEALTHCHECK CMD ["wget", "-q", "--spider", "http://127.0.0.1:8080/playback/presentation/2.3/"]
