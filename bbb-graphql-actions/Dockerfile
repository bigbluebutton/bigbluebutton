FROM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5 AS deps

WORKDIR /app
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm npm ci --no-progress

# ./bbb-dev enable builds this stage (docker-bake.hcl, <target>-dev):
# the dependencies; the source is mounted from the checkout
FROM deps AS dev
COPY --from=watchexec /watchexec /usr/local/bin/watchexec
# node_modules is a volume that outlives the image: npm ci runs again when the lockfile or
# Node differs from what it was installed for
RUN { node -v; cat package-lock.json; } | sha1sum > node_modules/.bbb-lock
# runs the checkout, and again when package-lock.json changes; the nodemon of npm start
# watches the source itself
CMD ["watchexec", "--shell=none", "--restart", "--watch", "package-lock.json", "--", \
     "sh", "-c", "s=$({ node -v; cat package-lock.json; } | sha1sum); [ \"$s\" = \"$(cat node_modules/.bbb-lock 2>/dev/null)\" ] || { npm ci && echo \"$s\" > node_modules/.bbb-lock; }; exec npm start"]
HEALTHCHECK --start-period=30m --start-interval=2s --interval=15s CMD ["nc", "-z", "127.0.0.1", "8093"]

FROM deps AS build
COPY . .
RUN npm run build && mv dist/index.js dist/bbb-graphql-actions.js && npm prune --omit=dev

FROM node:24.22.3-alpine@sha256:116b800c3754b440ee0aa3ed2f20f5bf3d99a554bfd9adeea09ea8017f6e85f5

RUN addgroup -S -g 998 bigbluebutton && adduser -S -u 998 -G bigbluebutton bigbluebutton

WORKDIR /usr/local/bigbluebutton/bbb-graphql-actions
COPY --from=build /app/dist ./
COPY --from=build /app/node_modules ./node_modules
COPY package.json package-lock.json ./

# Listen on all interfaces; other settings are read from env (src/config.ts)
ENV NODE_ENV=production SERVER_HOST=0.0.0.0
USER bigbluebutton
EXPOSE 8093
CMD ["node", "bbb-graphql-actions.js"]
