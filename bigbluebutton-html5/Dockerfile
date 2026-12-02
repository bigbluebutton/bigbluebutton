FROM node:24.22.3@sha256:49f7adaf9f1574bc45c20ea317139b39a59d7e758d0e93745e112fd85cb42623 AS deps

SHELL ["/bin/bash", "-o", "pipefail", "-c"]
WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm CI=true npm ci

# ./bbb-dev enable builds this stage (docker-bake.hcl, <target>-dev): the
# dependencies; the source is mounted from the checkout
FROM deps AS dev
COPY --from=watchexec /watchexec /usr/local/bin/watchexec
# node_modules is a volume that outlives the image: npm ci runs again when the lockfile or
# Node differs from what it was installed for
RUN { node -v; cat package-lock.json; } | sha1sum > node_modules/.bbb-lock
# runs the checkout, and again when package-lock.json changes; the dev server
# watches the source itself
CMD ["watchexec", "--shell=none", "--restart", "--watch", "package-lock.json", "--", \
     "sh", "-c", "s=$({ node -v; cat package-lock.json; } | sha1sum); [ \"$s\" = \"$(cat node_modules/.bbb-lock 2>/dev/null)\" ] || { npm ci && echo \"$s\" > node_modules/.bbb-lock; }; exec npx webpack serve --config webpack.config.js --port 8080"]
HEALTHCHECK --start-period=30m --start-interval=2s --interval=15s CMD ["curl", "-fsS", "-o", "/dev/null", "http://127.0.0.1:8080/"]

FROM deps AS build
ARG CLIENT_BUILD=0
COPY . .

# Same steps as build/packages-template/bbb-html5/build.sh
RUN sed -i "s/HTML5_CLIENT_VERSION/${CLIENT_BUILD}/g" private/config/settings.yml \
 && DISABLE_ESLINT_PLUGIN=true npm run build-safari && npm run build
# Rename all safari bundles to the hash of the last bundle
WORKDIR /app/dist
RUN HASH=$(ls | grep -Eo 'bundle\.[a-f0-9]{20}\.js' | head -n 1 | grep -Eo '[a-f0-9]{20}'); \
    if [ -z "$HASH" ]; then echo "Bundle hash not found."; else \
      for FILE in *.safari.js *.safari.js.map; do \
        [[ "$FILE" == *"$HASH"* ]] && continue; \
        mv "$FILE" "${FILE%%.safari.js*}.${HASH}.safari.js${FILE#*.safari.js}"; \
      done; \
    fi \
 && sed -i "s/?v=VERSION/?v=${CLIENT_BUILD}/g" index.html stylesheets/fonts.css \
 && for FILE in index.html stylesheets/fonts.css; do \
      if [ -f "$FILE.gz" ]; then gzip -9 -n -k -f "$FILE"; fi; \
    done

FROM nginxinc/nginx-unprivileged:1.30.6-alpine@sha256:f5116ed4606f3eb015dd4a8e28cb9b351476dc0ad4bc6e9f93b19cec130cdf03

COPY --from=build /app/dist /usr/share/bigbluebutton/html5-client
COPY --from=client-build bbb-html5.nginx* /usr/share/bigbluebutton/nginx/
COPY docker/default.conf /etc/nginx/conf.d/default.conf

EXPOSE 8080
HEALTHCHECK CMD wget -q --spider http://127.0.0.1:8080/html5client/ || exit 1
