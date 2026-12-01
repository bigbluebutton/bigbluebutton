FROM node:24.22.3@sha256:49f7adaf9f1574bc45c20ea317139b39a59d7e758d0e93745e112fd85cb42623 AS deps

WORKDIR /app
COPY package.json package-lock.json ./
# postinstall downloads the emoji images used by the PDF export
COPY scripts scripts
RUN --mount=type=cache,target=/root/.npm npm ci --no-progress

# ./bbb-dev enable builds this stage (docker-bake.hcl, <target>-dev):
# the dependencies; the source is mounted from the checkout
FROM deps AS dev
COPY --from=watchexec /watchexec /usr/local/bin/watchexec
# node_modules is a volume that outlives the image: npm ci runs again when the lockfile or
# Node differs from what it was installed for
RUN { node -v; cat package-lock.json; } | sha1sum > node_modules/.bbb-lock
# runs the checkout, and again when package-lock.json changes (emptying the twemoji volume, which
# postinstall would otherwise keep); the nodemon of npm start
# watches the source itself
CMD ["watchexec", "--shell=none", "--restart", "--watch", "package-lock.json", "--", \
     "sh", "-c", "s=$({ node -v; cat package-lock.json; } | sha1sum); [ \"$s\" = \"$(cat node_modules/.bbb-lock 2>/dev/null)\" ] || { find assets/twemoji -mindepth 1 -delete; npm ci && echo \"$s\" > node_modules/.bbb-lock; }; exec npm start"]
HEALTHCHECK --start-period=30m --start-interval=2s --interval=15s CMD ["curl", "-s", "-o", "/dev/null", "http://127.0.0.1:8787/"]

FROM deps AS build
COPY . .
RUN npm run build && mv dist/index.js dist/bbb-shared-notes-server.js && npm prune --omit=dev

FROM node:24.22.3-slim@sha256:873f586f3794f52281bd039bf02c048a0be08fde619338f9941bad1eb6b34530

# wkhtmltopdf is the PDF converter of the package (not available on Alpine). The Noto fonts are
# the ones a package install has through bbb-web (fonts-noto) and bbb-libreoffice-docker
# (fonts-noto-cjk); without them CJK, Indic and Thai text is missing from the PDF. fonts-liberation
# (a dependency of the package) gives Arial and Liberation Mono, which the notes' CSS asks for, the
# same metrics as on a package install.
RUN apt-get update && apt-get install -y --no-install-recommends wkhtmltopdf fonts-noto-core fonts-noto-cjk fonts-liberation \
 && rm -rf /var/lib/apt/lists/* \
 && groupadd -g 998 bigbluebutton && useradd -u 998 -g 998 -m bigbluebutton

WORKDIR /usr/share/bbb-shared-notes-server
COPY --from=build /app/dist ./
COPY --from=build /app/node_modules ./node_modules
COPY --from=build /app/assets ./assets
COPY package.json package-lock.json blocknote_schema.sql ./
COPY config/default.yml ./config/
# PDF conversion for containers, in place of the bbb-shared-notes-conversion systemd units
COPY docker/bbb-shared-notes-conversion.js ./

# Listen on all interfaces; deployments mount /etc/bigbluebutton/bbb-shared-notes-server.yml
ENV NODE_ENV=production SERVER_HOST=0.0.0.0
USER bigbluebutton
EXPOSE 8787
CMD ["node", "bbb-shared-notes-server.js"]
