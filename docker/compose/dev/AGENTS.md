# Working on code with the Docker Compose setup (for agents)

This file is for coding agents that change, test or debug BigBlueButton with `./bbb-dev`
(repository root). Components "enabled" from the checkout run from source inside their
containers. The guide for people is `docs/docs/development/docker-compose.md`.

## Rules

- First `./bbb-dev status`: it shows the domain, what runs from the checkout and each
  container's health. Edits to a component that is not listed there change nothing.
- The containers are shared with the user. Ask before `enable`, `disable`, `reset`, `down`,
  `setup`, `build`, or anything else that recreates containers or volumes.
- Never run `./bbb-dev` from another checkout or git worktree of this repository: it refuses.
- Databases: a schema change (`bbb_schema.sql`, `blocknote_schema.sql`) empties the database
  at the next `up -d`.
- After switching branches or pulling, the user runs `./bbb-dev up -d`: it builds changed
  `dev` stages. Ask before running it yourself.
- Do not print `.env` or `./bbb-dev apimate` output into logs or commits: they hold secrets.
- Do not run `./bbb-dev run`, `shell`, `tunnel` or `logs -f`: they are interactive or never
  return.

## Change and check a component

Replace `COMPONENT` with a name from `./bbb-dev help`.

1. Edit the source on the host. It is mounted into the containers (read-only, except for
   `akka` and `web`, whose build output goes to volumes).
2. See that it was applied:
   - reloads by itself: `html5`, `dashboard`, `actions`, `notes`, `playback`
   - `akka`: sbt recompiles and restarts
   - restarted on a change: `web`, `graphql-middleware`, `graphql-server`, `recorder`, `sfu`,
     `export`, `webhooks`, `recording`
3. Look for compile errors and exceptions: `./bbb-dev logs COMPONENT --since 2m`.
4. When you need it up again, restart and wait, so that the old process cannot answer:
   `./bbb-dev restart COMPONENT && ./bbb-dev wait COMPONENT`
   `wait` returns when the healthcheck passes, and fails with the log as soon as the process
   or the container exited or keeps restarting.

A first start or a `web`/`akka` rebuild takes minutes.

## Commands

These commands need no terminal:

    ./bbb-dev exec COMPONENT COMMAND...       # run COMMAND in the container
    ./bbb-dev logs COMPONENT --since 5m
    ./bbb-dev logs COMPONENT --tail 200
    ./bbb-dev restart COMPONENT
    ./bbb-dev wait COMPONENT [SECONDS]

Component names (`./bbb-dev help`) differ from some service names: `akka` is `apps-akka`,
`sfu` is `webrtc-sfu`, `html5` is `html5-client`.

## Checks, in the running container

Run the check for the component you changed:

| Component | Command |
|---|---|
| `html5` | `./bbb-dev exec html5 sh -c 'cd /app && npm run lint:file -- <path>'` |
| `notes` | `./bbb-dev exec notes sh -c 'cd /app && npm run typecheck && npm test && npm run lint'` |
| `export` | `./bbb-dev exec export npm test` |
| `graphql-middleware` | `./bbb-dev exec graphql-middleware sh -c 'cd /src && go test ./...'` |
| `actions` | its tests write next to the source, so they run on a copy: `./bbb-dev exec actions sh -c 'rm -rf /tmp/t && mkdir /tmp/t && cd /app && cp -r src package.json tsconfig*.json /tmp/t && ln -s /app/node_modules /tmp/t/node_modules && cd /tmp/t && npm test'` |

Lint may report errors that were there before your change: compare with the files you touched.

There is no verified test command here for `akka`, `web`, `dashboard`, `playback`, `sfu`,
`webhooks`, `recorder` and `recording`. For `akka` and `web` the log of the rebuild shows the
compile errors.

## Debugging

- `wait` says a service ended (or `status` shows `unhealthy`, or `starting` for long): its log
  says why, before `[Command exited with N]`. Fixing the source starts it again, as does
  `restart`.
- Requests go through nginx: `./bbb-dev logs nginx --since 5m`.
- Redis and the databases are no components, so use `docker compose` for them:
  `docker compose exec -T redis redis-cli <command>`
  `docker compose exec -T postgres psql -U postgres -d bbb_graphql -c '<query>'`

## Changing how a component runs from source

It is the `CMD` and `HEALTHCHECK` of the `dev` stage in the component's Dockerfile; see
`docker/README.md` ("Development stages"). A changed `dev` stage needs a rebuild
(`./bbb-dev up -d` builds it), so ask the user first.

## Changing `./bbb-dev run`

It is `view.sh` and `view.tmux.conf` here. After a change, run
`./docker/compose/dev/view.test.sh`: it needs tmux, no containers, and no terminal.
