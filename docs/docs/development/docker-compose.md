---
id: docker-compose-development
slug: /development/docker-compose
title: Develop with Docker Compose
sidebar_position: 2.5
description: Run BigBlueButton on your own machine with the components you work on from your checkout
keywords:
- development
- docker
- docker compose
- bbb-dev
---

This guide is for developers who want to change BigBlueButton and run the result on their own machine. With `./bbb-dev`, Docker Compose runs BigBlueButton from the published container images, and the components you work on run from your checkout. You don't need a BigBlueButton server.

This guide doesn't cover a production install (see [Install with Docker Compose](/administration/docker-compose)) or development on an installed server (see the [Development Guide](/development/guide)). The Compose setup has no FreeSWITCH, so you can't test dial-in with it.

## Before you begin

You need the following on your machine:

- Docker Engine 28 or later with the Compose plugin 2.35 or later and Buildx
- Git and `openssl`
- [tmux](https://github.com/tmux/tmux), only for `./bbb-dev run`
- The free ports and subnets listed in the [requirements of the Compose install](/administration/docker-compose#requirements)

## Start BigBlueButton

1. Clone the repository and switch to the branch:

   ```bash
   git clone https://github.com/bigbluebutton/bigbluebutton.git
   cd bigbluebutton
   git checkout v4.1.x-develop
   ```

2. Create the settings and certificates:

   ```bash
   ./bbb-dev setup
   ```

   `setup` writes `.env` with new secrets, creates a local certificate authority (CA) and a certificate for `bbb.localhost`, and lets bbb-web trust them. To use another domain, run `./bbb-dev setup DOMAIN` instead, and make `DOMAIN` resolve to your machine.

3. Add `data/dev-ca/rootCA.pem` to the trusted certificates of your browser or operating system. Running `setup` again keeps the CA, so you do this once.

4. Start the containers:

   ```bash
   ./bbb-dev up -d
   ./bbb-dev wait web
   ```

   When bbb-web is ready, `wait` prints `web is up`.

5. Create a meeting with API Mate:

   ```bash
   ./bbb-dev apimate
   ```

   Your browser opens API Mate for your server. If no browser can open, the command prints the link. The link contains your shared secret, so don't share it.

To stop everything, run `./bbb-dev down`. Any command that `./bbb-dev` doesn't know goes to `docker compose` with its arguments.

## Run a component from your checkout

A component that you enable runs from source: its container starts the development mode itself.

1. Enable the component. For example, for the HTML5 client:

   ```bash
   ./bbb-dev enable html5
   ```

   The first start downloads dependencies and compiles, which takes several minutes for `web` and `akka`.

2. Check what runs from your checkout:

   ```bash
   ./bbb-dev status
   ```

   The component appears under `From your checkout`.

3. Change a source file. See [Apply source changes](#apply-source-changes) for what happens next.

To enable every component, run `./bbb-dev enable all`. To go back to the published images, run `./bbb-dev disable COMPONENT` or `./bbb-dev disable all`.

:::caution

Enabling or disabling `graphql-server` or `notes` empties its database if the schema in the new container differs from the one before.

:::

`bbb-webrtc-sfu`, `bbb-webrtc-recorder`, `bbb-webhooks` and `bbb-playback` have their own repositories. `enable` clones them into your checkout, at the version in the component's `*.placeholder.sh` file.

## Apply source changes

The following table shows how each component picks up a change:

| Component | Service in Compose | After a source change |
|---|---|---|
| `html5` | `html5-client` | The webpack dev server reloads |
| `dashboard` | `learning-dashboard` | The webpack dev server reloads |
| `playback` | `playback` | The React dev server reloads |
| `actions` | `graphql-actions` | nodemon restarts the service |
| `notes` | `shared-notes-server` | nodemon restarts the service |
| `akka` | `apps-akka` | sbt recompiles and restarts the service |
| `web` | `web` | The service is built again and restarted, which takes a while |
| `graphql-middleware` | `graphql-middleware` | The service is restarted |
| `export` | `export-annotations` | The service is restarted |
| `webhooks` | `webhooks` | The service is restarted |
| `graphql-server` | `graphql-server` | Hasura is restarted with your metadata |
| `recorder` | `webrtc-recorder` | The service is restarted |
| `sfu` | `webrtc-sfu` | The service is restarted |
| `recording` | `recording-workers`, `recording-archive-worker`, `recording-starter`, `recording-caption-inbox` | The services are restarted. `recording-cleanup` runs the daily cleanup of its image |
| `nginx`, `init` | `nginx`, `init` | Nothing: they only run as images |

Restarting `akka` or another server component disrupts running meetings.

Some changes need one more step:

- **Database schema** (`bbb_schema.sql` or `blocknote_schema.sql`): run `./bbb-dev up -d`. The database is created again, empty.
- **npm dependencies** of `html5`, `dashboard`, `actions`, `notes` or `playback`: installed again when `package-lock.json` changes, before the service restarts.
- **npm dependencies** of `export`, `sfu` or `webhooks`, and **the `dev` stage** of a component's Dockerfile: they are in the image. Run `./bbb-dev up -d`, which builds it again.

## Switch branches

After `git switch`, `git pull` or a rebase, run:

```bash
./bbb-dev up -d
```

`up` builds the `dev` stages that changed and recreates the containers whose files changed. If a stage doesn't build, for example without a network, `up` warns and starts the earlier images. `./bbb-dev run` does the same before it opens the viewer. Everything else follows by itself: changed source, `package-lock.json` files and the libraries of `akka` and `web` restart or rebuild the components that use them. A changed database schema empties that database.

The clones of `bbb-webrtc-sfu`, `bbb-webrtc-recorder`, `bbb-webhooks` and `bbb-playback` are repositories of their own, which a switch here doesn't change. If the branch needs another version, `up` warns, and you switch the clone yourself.

If a component still acts as if built from old code or dependencies, run `./bbb-dev reset COMPONENT` (see [Troubleshoot](#troubleshoot)).

## Watch and control the containers

To see all containers in one terminal, run:

```bash
./bbb-dev run
```

`run` starts the containers and opens tmux with a list on the left, in the groups `source/` and `image/`, and the log of the selected container on the right. The bottom line shows the keys for where you are. The `API Mate` button at the bottom left opens API Mate without showing your shared secret.

The following keys work in each place:

| Where | Keys |
|---|---|
| List | Arrow keys, `j`, `k` or a click select. `Enter` moves into the log. `r` restarts the container. `/` searches its log. `q` quits, and the containers keep running |
| Log | `Ctrl-a` goes back to the list. `Ctrl-c` opens a shell. To search, scroll up and press `?`, or press `Ctrl-b`, then `/` |
| Search | `n` goes to the next older match and `N` to the next newer one. `q` goes back to the live log |

The dot before a name shows the state of the container:

- **Green:** it runs.
- **Yellow:** it builds or starts, or you stopped its service for a shell.
- **Red:** its process ended or waits for a fix, Docker reports it unhealthy, or the container crashes and restarts or exited with an error.
- **Grey:** it finished, such as `init`.

An `x` instead of a dot means that the log view ended. Press `r` to start it again.

### Open a shell in a container

1. In the list, select a container, then press `Ctrl-a`.
2. Press `Ctrl-c`. For a `source/` container, its service stops, and you get a shell in a new container with the same mounts and settings, which other services reach under the same name. The command of the service is shown, so you can run it by hand. For an `image/` container, you get a shell next to its running process.
3. Run `exit`. A stopped service starts again, and the log comes back.

Outside the viewer, `./bbb-dev shell COMPONENT` does the same for a component from your checkout.

`run` uses its own tmux server and doesn't read your tmux settings. Inside your own tmux, press your prefix twice, or your keys go to the outer tmux.

## Work with one component

The following commands act on one component. Replace `COMPONENT` with a name from `./bbb-dev help`:

```bash
./bbb-dev run COMPONENT          # restart it and follow its log
./bbb-dev logs COMPONENT -f      # follow its log
./bbb-dev restart COMPONENT      # restart it
./bbb-dev wait COMPONENT         # wait until it is up
./bbb-dev exec COMPONENT         # open a shell in its container
./bbb-dev reset COMPONENT        # remove its build output and caches, then start it again
```

`wait` returns when the healthcheck of the component passes, and fails and prints the log as soon as its process ends, or its container exits or keeps restarting. It waits up to 600 seconds, or as many as you give after the name. For a component without a healthcheck, running is all it can check.

To run a command instead of a shell, add it after the component. For example, to run the tests of bbb-export-annotations:

```bash
./bbb-dev exec export npm test
```

## Run your own image

To test a component as its production image, built from your checkout:

1. Build the image:

   ```bash
   ./bbb-dev build html5
   ```

2. Run it:

   ```bash
   ./bbb-dev enable html5 --image
   ```

After a source change, run both commands again. To go back to running from source, run `./bbb-dev enable html5`. `./bbb-dev build` without a component builds all images, and `--no-cache` builds without the build cache.

## Use your own certificate

You need the certificate chain as `fullchain.pem` and its key, without a passphrase, as `privkey.pem`, both in one directory.

1. Run `setup` with the directory and a domain that the certificate covers:

   ```bash
   ./bbb-dev setup --cert CERT_DIR DOMAIN
   ```

   Replace `CERT_DIR` with the directory and `DOMAIN` with the domain. If `.env` already has another domain, change `BBB_DOMAIN` in `.env` first. The domain must resolve to your machine.

2. Apply the certificate to the running containers:

   ```bash
   ./bbb-dev restart certbot
   ./bbb-dev restart web
   ```

`setup` copies both files to `data/certs`, lets bbb-web trust the certificate, and keeps it when you run `setup` again without `--cert`. After you renew the certificate, repeat both steps. To go back to a generated certificate, remove `data/certs/own` and run `./bbb-dev setup`.

`setup` stops if the key doesn't match or the certificate has expired. It also checks that the certificate covers the domain, except with LibreSSL, the `openssl` that comes with macOS.

## Share your setup on a public URL

`./bbb-dev tunnel` is experimental. It shares your setup on a temporary public URL, for example to join a meeting from a phone:

```bash
./bbb-dev tunnel
```

:::caution

Anyone with the URL reaches your development setup, including the dev servers of components that run from source.

:::

The command prints the URL and an API Mate link. Create meetings with that link. Press `Ctrl-C` to close the tunnel.

The tunnel uses a [Cloudflare quick tunnel](https://developers.cloudflare.com/cloudflare-one/networks/connectors/cloudflare-tunnel/do-more-with-tunnels/trycloudflare/) for web traffic and [bore](https://github.com/ekzhang/bore) for audio, video and screen sharing. Neither needs an account. Starting and closing the tunnel restarts the services that use the domain, which interrupts running meetings.

## How it works

Each component has files in `docker/compose/dev/` that hold what differs in development. `enable` adds a component's file to `COMPOSE_FILE` in `.env`, so a plain `docker compose` runs the same setup. Put your own settings in `docker-compose.override.yml`, which Compose reads last.

A container that runs from source runs the `dev` stage of the component's Dockerfile, which `enable` and `up` build and which shares its base images and packages with the production stages.

What such a container runs, watches and checks is the `CMD` and `HEALTHCHECK` of the `dev` stage in the component's Dockerfile: [watchexec](https://github.com/watchexec/watchexec) runs the service from your checkout and restarts it after a change. Its file in `docker/compose/dev/` only mounts the checkout. For `export`, `sfu`, `webhooks`, `graphql-server` and `recording` the `dev` stage builds on their production image, so the first `enable` builds that image, which takes several minutes for `sfu` and `recording`. `akka` and `web` build into volumes, so your checkout gets no build output.

A container that runs from source is `healthy` when its service answers, so `docker compose up -d --wait` works with it. Until then, for up to 30 minutes after the container starts, Docker shows `starting`.

If the service ends, for example because a dependency isn't up yet or the code doesn't compile, the container stays, so that you can read the log and open a shell. The next change of the source starts the service again, and so does `./bbb-dev restart COMPONENT`. Docker shows the container as `unhealthy`, or still `starting` in the first 30 minutes; `./bbb-dev run` shows it in red, and `./bbb-dev wait` fails, as it does when a container exits with an error or keeps restarting. The same holds when sbt (`akka`), nodemon (`actions`, `notes`) or a dev server (`html5`, `dashboard`, `playback`) waits for a fix after a failed compile or a crash, even while the last working version still answers.

## Troubleshoot

The following list covers common problems:

- **Your browser warns about the certificate.** Add `data/dev-ca/rootCA.pem` to its trusted certificates.
- **A component from source acts as if built from old code or dependencies.** Run `./bbb-dev reset COMPONENT`. It removes the volumes of that component's file in `docker/compose/dev/` (build output, `node_modules`, caches; no meetings, recordings or databases) and starts it again, so it builds from scratch.
- **A container is red in `run`, or `wait` says it ended.** Its process ended. Run `./bbb-dev logs COMPONENT`, fix the cause, then run `./bbb-dev restart COMPONENT`.
- **`The containers belong to the checkout in ...`** The containers were created from another checkout. Run `./bbb-dev` there.
- **`.env is set up for ..., not ...`** Change `BBB_DOMAIN` in `.env`, then run `setup` again.
- **`The CA in data/dev-ca is not for ...`** Remove `data/dev-ca`, remove the old CA from your browser, then run `setup` again and trust the new CA.
- **`No local image ...`** Run `./bbb-dev build COMPONENT` first.
- **`... exists but is no git clone`** Move the directory away, then enable the component again.
- **`run opens an interactive screen`** You have no terminal, for example in a script. Use `up -d`, `wait` and `logs` instead.

## What's next

- Run `./bbb-dev help` for every command and component.
- See [the container images](https://github.com/bigbluebutton/bigbluebutton/blob/v4.1.x-develop/docker/README.md) for their configuration and the `dev` stages.
- See the [Development Guide](/development/guide) for how the components fit together.
