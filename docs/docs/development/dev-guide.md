---
id: guide
slug: /development/guide
title: Development Guide
sidebar_position: 2
description: BigBlueButton Development Guide
keywords:
- development
- developer
---

Welcome to the BigBlueButton Developer's Guide for BigBlueButton 4.1.

This document gives you an overview of how to set up a development environment for BigBlueButton 4.1.

## Before you begin

You first need to set up a BigBlueButton 4.1 server. See the instructions at [Install BigBlueButton 4.1](/administration/install).

## Overview

A BigBlueButton server is built from a number of components that correspond to Ubuntu packages. Some of these components are

- bbb-web -- Implements the BigBlueButton API and conversion of documents for presentation
- bbb-akka-apps -- Server side application that handles the state of meetings on the server
- bbb-akka-fsesl -- server component handling the communication with FreeSWITCH
- bbb-learning-dashboard -- a live dashboard available to moderators, which displays user activity information that can be useful for instructors
- bbb-fsesl-akka -- Component to send commands to FreeSWITCH
- bbb-playback-presentation -- Record and playback script to create presentation layout
- bbb-playback-video -- Record and playback script to create video layout
- bbb-export-annotations -- Handles capture of breakout content and annotated presentation download
- bbb-webrtc-sfu -- Signaling server that bridges clients to FreeSWITCH and mediasoup
- mediasoup -- WebRTC media server for sending/receiving/recording video (webcam and screenshare)
- bbb-freeswitch-core -- WebRTC media server for sending/receiving/recording audio
- bbb-graphql-server -- Handles GraphQL queries and subscriptions from clients, checks user permissions
- bbb-graphql-middleware -- forwards messages between the clients and bbb-graphql-server, json-patch minimizes the info needed to be sent
- bbb-graphql-actions -- handles requests from the clients on their way to the core
- bbb-webrtc-sfu -- manages media connections
- bbb-webrtc-recorder -- handles recording of the media
- bbb-transcription-controller -- an optional component managing captions for third party services like VOSK or Gladia
- bbb-shared-notes-server -- Hocuspocus server that acts as the collaboration backend for BlockNote (the Shared Notes component)
- bbb-whiteboard-server -- the element sync server of the Excalidraw whiteboard, written in Go (source in `bbb-whiteboard-server/`): it merges, sequences and stores whiteboard elements
- bbb-webhooks -- an optional componen, listens for all events on BigBlueButton and sends POST requests with details about these events to hooks registered via an API

This document describes how to set up a development environment using an existing BigBlueButton 4.1 server. Once the environment is set up, you will be able to make custom changes to BigBlueButton source code, compile it, and replace the corresponding components on the server (such as updating the BigBlueButton client).

The instructions in this guide are step-by-step so you can understand each step needed to modify a component. If you encounter problems or errors at any section, don't ignore the errors. Stop and double-check that you have done the step correctly. If you are unable to determine the cause of the error, do the following

- First, use Google to search for the error. There is a wealth of information in [bigbluebutton-dev](https://groups.google.com/forum/?fromgroups=#!forum/bigbluebutton-dev) that has been indexed by Google.
- Try doing the same steps on a different BigBlueButton server.
- Post a question to bigbluebutton-dev with a description of the problem and the steps to reproduce. Post logs and error messages to [Pastebin](https://pastebin.com) link them in your post.

#### You Have a Working BigBlueButton Server

Before you can start developing on BigBlueButton, you must install BigBlueButton (see [installation steps](/administration/install)) and ensure it's working correctly. Make sure there were no errors during the installation and that you can join a session successfully.

We emphasize that your BigBlueButton server must be working **before** you start setting up the development environment. Be sure that you can log in, start sessions, join the audio bridge, share your webcam, and record and play back sessions -- you can verify this if you install [Greenlight](/greenlight/v3/install) or navigate to [API MATE](https://bigbluebutton.github.io/api-mate/) using your server's secret and url (just run the command `bbb-conf --salt` to obtain a link for API MATE).

By starting with a working BigBlueButton server, you have the ability to switch back-and-forth between the default-packaged components and any modifications you make.

For example, suppose you modify the BigBlueButton client and something isn't working (such as the client is not fully loading), you can easily switch back to the default-packaged client and check that it's working correctly (thus ruling out any environment issues that may also be preventing your modified client from loading).

**Another Note:** These instructions assume you have Greenlight installed so you can create and join meetings to test your setup. Alternatively you can use API MATE (just run the command `bbb-conf --salt` to obtain a link for API MATE).

#### Developing on Windows

To develop BigBlueButton from within Windows, you have two options:

- use Windows Subsystem for Linux
- use VMWare Player or VirtualBox to create a virtual machine (VM).

Choose the OS to be Ubuntu 24.04 64-bit. The associated documentation for VMWare Player and VirtualBox or WSL will guide you on setting up a new 24.04 64-bit VM.

**Note:** When setting up the VM, it does not matter to BigBlueButton if you set up Ubuntu 24.04 server or desktop. If you install desktop, you'll have the option of using a graphical interface to edit files. When running the VM, you will need a host operating system capable of running a [64-bit virtual machine](https://stackoverflow.com/questions/56124/can-i-run-a-64-bit-vmware-image-on-a-32-bit-machine).

#### Developing on Linux host via container

Consider using a Docker setup for a development environment - [https://github.com/bigbluebutton/docker-dev](https://github.com/bigbluebutton/docker-dev). This is the way most of the core developers follow.

#### Root Privileges

**Important:** The setup is **much** easier if you develop as user 'bigbluebutton' and just add a home directory via

```
usermod -a -G sudo bigbluebutton
mkhomedir_helper bigbluebutton # to add homedir to existing user
chown -R bigbluebutton:bigbluebutton /home/bigbluebutton/
sudo passwd bigbluebutton # to set password for the user bigbluebutton if not done yet
sudo su - bigbluebutton
# if you cannot switch to user bigbluebutton, you may need to switch /bin/false to /bin/bash for user bigbluebutton in /etc/passwd
# and then retry "sudo su - bigbluebutton"
# Note that you may want to disable terminal sessions for user bigbluebutton if you will later use the server in production
```

#### wget

You'll need to download some files throughout these instructions using wget. If it's not installed on your server, you can install the package using the following command

```bash
sudo apt-get install wget
```

#### Have a GitHub Account

The BigBlueButton [source is hosted on GitHub](https://github.com/bigbluebutton/bigbluebutton). You need a GitHub account. In addition, you need to be very familiar with how git works. Specifically, you need to know how to

- clone a repository
- create a branch
- push changes back to a repository

If you have not used git before, or if the terms **_clone_**, **_branch_**, and **_commit_** are unfamiliar to you, stop now. These are fundamental concepts to git that you need to become competent with before trying to develop on BigBlueButton. To become competent, a good place to start is this [free book](https://git-scm.com/book) and [GitHub Help pages](https://help.github.com/).

Using GitHub makes it easy for you to work on your own copy of the BigBlueButton source, store your updates to the source to your GitHub account, and make it easy for you to [contribute to BigBlueButton](/support/faq#contributing-to-bigbluebutton).

#### Subscribe to bigbluebutton-dev

We recommend you subscribe to the [bigbluebutton-dev](https://groups.google.com/group/bigbluebutton-dev/topics?gvc=2) mailing list to follow updates to the development of BigBlueButton and to collaborate with other developers. Make sure to include a brief note when you request access so we can distinguish you from spam bots.

## Set up a Development Environment

#### (Recommended) On Linux host we highly recommend using 'docker-dev'

Consider using a Docker setup for a development environment - [https://github.com/bigbluebutton/docker-dev](https://github.com/bigbluebutton/docker-dev)
It includes all you need to be able to run a local BigBlueButton development environment

#### Alternative - Develop with Docker Compose

`docker-compose.yml` in the repository root runs BigBlueButton from the published container images (see [Install with Docker Compose](/administration/docker-compose) for the requirements). In a checkout of the repository, you can run it on your own machine and replace the image of the component you work on with your own build.

Start from a checkout:

```bash
git clone https://github.com/bigbluebutton/bigbluebutton.git
cd bigbluebutton
git checkout v4.1.x-develop
```

Run the local Docker Compose setup script:

```bash
./docker/compose/setup-dev.sh
```

It fills the empty settings of `.env` (the domain, `BBB_PUBLIC_IP=127.0.0.1` and new secrets) and keeps values already set. It creates a local CA in `data/dev-ca`, limited to the domain by a name constraint, and a certificate for the domain in `data/certs`. It creates a Java truststore with the CA for `bbb-web`, and a `docker-compose.override.yml` that uses it. An existing `docker-compose.override.yml` is left unchanged; the script then prints the two settings to add. Without an argument the script uses `BBB_DOMAIN` from `.env` (`bbb.localhost` when it is empty). Another domain: `./docker/compose/setup-dev.sh <domain>` on the first run; later, change `BBB_DOMAIN` in `.env` and remove `data/dev-ca` first.

Add `data/dev-ca/rootCA.pem` to the trusted certificates of your browser or operating system. Running the script again keeps the CA, so you trust it only once.

Then start it:

```bash
docker compose up -d
```

and open `https://bbb.localhost` (browsers resolve `*.localhost` to the loopback address).

To run your own build of a component, build its image, set it in `.env` and add its service to `docker-compose.override.yml` (`docker-compose.override.sample.yml` has a block for each), e.g. for bbb-web:

```bash
BBB_IMAGE_REGISTRY=localhost BBB_IMAGE_TAG=dev docker buildx bake -f docker-bake.hcl --load --set '*.platform=linux/amd64' web
echo BBB_WEB_IMAGE=localhost/bbb-web:dev >> .env
```

```yaml
services:
  web:
    pull_policy: never
```

`pull_policy: never` lets `docker compose pull` skip the local image. Then `docker compose up -d web`. The variable names of all images are in "Run another version of one component" on the Docker Compose page.

For the HTML5 client, run the webpack dev server on your machine (Node 24), as `bigbluebutton-html5/run-dev.sh` does: a changed source file is recompiled and reloaded in the browser without a restart.

```bash
cd bigbluebutton-html5 && npm ci && npm start
```

Then uncomment the HTML5 block at the end of `docker-compose.override.yml` (from `docker-compose.override.sample.yml`), with variant (a), and run `docker compose up -d nginx`. nginx then proxies `/html5client/` to port 3000 of your machine and serves the locales from the source tree. The dev server listens on all interfaces, so it is reachable from your network. If a firewall denies incoming connections, allow port 3000 from the compose network (172.30.82.0/24), e.g. `ufw allow from 172.30.82.0/24 to any port 3000 proto tcp`.

Without Node on your machine, use variant (b) instead: it runs the dev server in a container. The first start runs `npm ci` into a volume and compiles (about two minutes; until then `/html5client` answers 502).

#### Alternative - add a development environment to a [locally running] working BigBlueButton server

First, you need to install the core development tools.

```bash
sudo apt-get install git-core openjdk-21-jdk-headless
```

With the JDK installed, you need to set the JAVA_HOME variable. Edit `~/.profile` (here we are using vim to edit the file)

```bash
vi ~/.profile
```

Add the following line at the end of the file

```bash
export JAVA_HOME=/usr/lib/jvm/java-21-openjdk-amd64
```

Reload your profile (this will happen automatically when you next login, but we'll do it explicitly here to load the new environment variable).

```bash
source ~/.profile
```

Do a quick test to ensure JAVA_HOME is set.

```bash
$ echo $JAVA_HOME
/usr/lib/jvm/java-21-openjdk-amd64
```

In the next step, you need to install a number of tools using sdkman.

```bash
curl -s "https://get.sdkman.io" | bash
source "$HOME/.sdkman/bin/sdkman-init.sh"

sdk install gradle 9.8.0
sdk install sbt 1.10.7
sdk install maven 3.5.0
```

A system-wide Grails install is no longer needed: bbb-web is built with the
Gradle wrapper (`./gradlew`), which provisions the Grails toolchain itself.

### Checking out the Source

With the development tools installed, we'll next clone the source in the following directory:

```
/home/bigbluebutton/dev
```

Using your GitHub account, do the following

1. [Fork](https://help.github.com/fork-a-repo/) the BigBlueButton repository into your GitHub account
2. Clone your repository into your `~/dev` folder

After cloning, you'll have the following directory (make sure the `bigbluebutton` directory is within your `dev` directory).

```
/home/bigbluebutton/dev/bigbluebutton
```

Confirm that you are working on the `v4.1.x-release` branch.

```bash
cd /home/bigbluebutton/dev/bigbluebutton
git status
```

BigBlueButton 4.1 source code lives on branch `v4.1.x-release`. This is where any patches to 4.1 will be merged. If you are looking to customize your BigBlueButton 4.1 clone to fit your needs, this is the branch to use.

For the purpose of these instructions we'll assume you are only tweaking your clone of BigBlueButton. Thus we recommend you checkout branch `v4.1.x-release`.

```
On branch v4.1.x-release
Your branch is up-to-date with 'origin/v4.1.x-release'.
nothing to commit, working directory clean
```

The first thing we need to do is to add the remote repository to our local clone.

```bash
git remote add upstream https://github.com/bigbluebutton/bigbluebutton.git
```

You can now check your local list of tracked repositories to verify that the addition worked. You should see at least two results (origin and upstream). The one named "origin" should link to your personal fork and is the repository that you cloned. The second result "upstream" should link to the main BigBlueButton repository.

```bash
git remote -v
```

After, we need to fetch the most up to date version of the remote repository.

```bash
git fetch upstream
```

You are now ready to create a new branch to start your work and base the `v4.1.x-release` release branch

```bash
git checkout -b my-changes-branch upstream/v4.1.x-release
```

"checkout" switches branches

"-b" is an option to create a new branch before switching

"my-changes-branch" will be the name of the new branch

"upstream/v4.1.x-release" is where you want to start your new branch

You should now confirm that you are in the correct branch.

```bash
git status

# On branch my-changes-branch
nothing to commit (working directory clean)
```

<!--

TODO: Add high-view diagrams
# Production Environment

Okay. Let's pause for a minute.

You have set up the necessary tools and cloned the source, but if you are going to start making changes to BigBlueButton code you need to understand how the parts interact.

Below is an overview of the different components in a production set-up. When developing you want to change your configuration settings to load new changes instead of the ones deployed for production.
-->

### (Optional) Install Greenlight

Note that at this point we recommend installing and using [Greenlight](/greenlight/v3/install) or using API-MATE (link can be found when you run `$ bbb-conf --salt`).

You can access https://BBB_DOMAIN , and you will be able to join meetings.

## Developing the HTML5 client

Before starting development on the HTML5 client, make sure you have cloned the [BigBlueButton repository](https://github.com/bigbluebutton/bigbluebutton)
and switched to the `bigbluebutton-html5` directory:

```bash
$ git clone git@github.com:bigbluebutton/bigbluebutton.git
$ cd bigbluebutton/bigbluebutton-html5/
```

### Background

The HTML5 client has seen several major refactors. As of BigBlueButton 3.0 the client code is served directly by NginX, removing several component dependencies we used to have.
Make sure to check the HTML5 portion of the [Architecture page](/development/architecture#html5-client).

There is one change required to settings.yml to get webcam and screenshare working in the client (assuming you're using HTTPS already). The first step is to find the value for `kurento.wsUrl` packaged settings.yml.

```bash
grep "wsUrl" /usr/share/bigbluebutton/html5-client/private/config/settings.yml
```

Next, override the `wsURL` so that it remains the same even if you switch branches:

```bash
HOST=$(grep -v '#' /etc/bigbluebutton/bbb-web.properties | sed -n '/^bigbluebutton.web.serverURL/{s/.*\///;p}')
sudo test -s /etc/bigbluebutton/bbb-html5.yml || sudo sh -c "echo '{}' > /etc/bigbluebutton/bbb-html5.yml"
sudo yq-go e -i ".public.kurento.wsUrl = \"wss://$HOST/bbb-webrtc-sfu\"" /etc/bigbluebutton/bbb-html5.yml
sudo bbb-conf --restart
```

Edit `/usr/share/bigbluebutton/nginx/bbb-html5.nginx` and comment the line that includes `bbb-html5.nginx.static`, then uncomment the line that includes `bbb-html5.nginx.dev`.
After that, restart nginx with: `sudo systemctl restart nginx`

This is a development-only change to a packaged file (`run-dev.sh` makes the same switch, and `deploy.sh` switches back); the next `bbb-html5` package upgrade restores the static include. Remember to revert the change when you stop using the development client.

Install the npm dependencies.

```bash
$ npm install
```

Finally, run the HTML5 code and have it served.

```bash
$ npm start
```

The last couple of steps could alternatively be done with the `run-dev.sh` script (running in developer mode)
or `deploy.sh` to run in production mode and have the client files served by NginX.

### `/private/config`

All configurations are located in **/private/config/settings.yml**. Starting with BigBlueButton 3.0 this file is actually picked by `bbb-apps-akka` and the settings are passed to the clients.
Note that individual configuration settings are overridden with their values (if defined) from file `/etc/bigbluebutton/bbb-html5.yml` (if the file exists).

## Build bbb-common-message

The bbb-common-message is required by a few components of BigBlueButton. So it is required to build this
first. Otherwise, you will run into compile errors.

```bash
cd ~/dev/bigbluebutton/bbb-common-message
./deploy.sh
```

## Scala unit tests

The unit tests of `bbb-common-message`, `akka-bbb-apps` and `bbb-common-web` run on every pull request that changes one of these modules, in the GitHub Actions workflow `.github/workflows/scala-unit-tests.yml`. A failing test marks the pull request check as failed; it does not block the package build. To run the same tests locally, publish `bbb-common-message` first, because the other two modules depend on its snapshot:

```bash
cd ~/dev/bigbluebutton/bbb-common-message
sbt publishLocal test
cd ../akka-bbb-apps
sbt test
cd ../bbb-common-web
sbt test
```

The tests of `bigbluebutton-web` (Gradle) are not part of this workflow.

## Developing BBB-Web

```bash
cd ~/dev/bigbluebutton/bigbluebutton-web
```

To rebuild and deploy your changes, replacing the existing `bbb-web` in `/usr/share/bbb-web`:

```bash
./deploy_to_usr_share.sh --build
```
The --build option builds bbb-common-web, which is required when building bbb-web for the first time. After that, if you have not changed the bbb-common-web source code, you can omit the --build option.

Alternatively, to run bbb-web in development mode on port 8090 without replacing the deployed files:

```bash
./run-dev.sh --build
```

## Developing Akka-Apps

You can manually run the application.

```bash
cd ~/dev/bigbluebutton/akka-bbb-apps
./run.sh
```

Don't forget to modify `services.bbbWebAPI` and `services.sharedSecret` in /etc/bigbluebutton/bbb-apps-akka.conf, to get it work properly. For instance, these are necessary for starting the breakout rooms.

You can deploy locally akka-apps by building a simple .deb package using `sbt` and deploying it right away:

```
sbt debian:packageBin
dpkg -i ./target/bbb-apps-akka_<tab>.deb
```

## Developing Akka-FSESL

You need to build the FS ESL library

```bash
cd ~/dev/bigbluebutton/bbb-fsesl-client
./deploy.sh
```

Then you can run the application.

```bash
cd ~/dev/bigbluebutton/akka-bbb-fsesl
./run.sh
```

You can deploy locally akka-fsesl by building a simple .deb package using `sbt` and deploying it right away:

```
sbt debian:packageBin
dpkg -i ./target/bbb-fsesl-akka_<tab>.deb
```
## Developing bbb-export-annotations

You can manually run the service.
When running, it'll process export jobs stored in Redis containing the state of the whiteboard at the time of the request.

```
cd ~/dev/bigbluebutton/bbb-export-annotations
./run-dev.sh
```

`run-dev.sh` installs the npm dependencies, stops the `bbb-export-annotations` service so that you're not running two copies in parallel, and starts the export with the same configuration as the service: `config/default.json`, then `/etc/bigbluebutton/bbb-export-annotations/production.json`, then the environment variables (if that file exists, your user must be able to read it, or the export stops with "cannot be read"). A plain `npm start` reads only `config/default.json` and ignores the override without a message.

If you run into permission issues, set `shared.presAnnDropboxDir` in `/etc/bigbluebutton/bbb-export-annotations/production.json` to a folder in your home directory
and make sure your user account has access to the presentation directory (see "Developing BBB-Web").

The output goes to the terminal; `journalctl -u bbb-export-annotations -e` shows the logs of the service.

The job only carries the page sizes: the collector reads the drawings from bbb-whiteboard-server (`whiteboardServer` in `config/default.json`), and `lib/excalidraw-svg` draws them (see its README). That renderer writes text with the Excalidraw fonts, which the package installs in `/usr/local/share/fonts/excalidraw/`; when running from source, `./deploy.sh` installs them. `npm test` runs the renderer's tests.

## Developing the Learning Dashboard

The Learning Analytics Dashboard is a React application bundled with [webpack](https://webpack.js.org/), the same bundler the HTML5 client uses. It is served as static files by nginx under `/learning-analytics-dashboard/`.

To work on it with hot reload, run (as user `bigbluebutton` on your development server):

```bash
cd ~/dev/bigbluebutton/bbb-learning-dashboard
./run-dev.sh
```

This starts webpack-dev-server on port 3100 and installs an nginx location that proxies `/learning-analytics-dashboard/` to it, including the hot-module-reload websocket, which connects back through nginx on port 443.

To build the production bundle and have nginx serve the static files instead, run:

```bash
./deploy.sh
```

Environment variables for the dashboard (for example `REACT_APP_EXTERNAL_HELP_PAGE_URL`, which adds an external help link) are read from `bbb-learning-dashboard/.env`; copy `.env.example` to `.env` to get started. Setting `REACT_APP_STANDALONE_MODE=true` at build time produces a build that loads `learning_dashboard_data.json`, locales, and the presentation from paths relative to the exported dashboard, for serving outside of a BigBlueButton server.

## Troubleshooting

### Welcome to NGINX page

If you get the "Welcome to NGINX" page. Check if bigbluebutton is enabled in nginx. You should see **bigbluebutton** in `/etc/nginx/sites-enabled`.

If not, enable it.

```bash
sudo ln -s /etc/nginx/sites-available/bigbluebutton /etc/nginx/sites-enabled/bigbluebutton

sudo /etc/init.d/nginx restart
```

### Pausing/Restarting VM gives wrong date in commit

If you are developing using a VM and you've paused the VM and later restart it, the time on the VM will be incorrect. The incorrect time will affect any commits you do in GitHub.

To ensure your VM has the correct time, you can install ntp with

```bash
sudo apt-get install ntp
sudo /etc/init.d/ntp restart
```

and then do the following after starting the VM from a paused state

```bash
sudo /etc/init.d/ntp restart
```

The above will re-sync your clock.

### Resolving Conflicts Between Java Versions

In situations where multiple versions of Java are installed, BBB components may encounter build errors. One such error message could state, for example, that `'21' is not a valid choice for '-release'`. This specific error arises when the `bbb-common-message` component requires Java 21 for its operation, but the `sbt` build tool is using an older version instead.

To address this, you need to set the appropriate Java version. The following command will set Java 21 as the active version:

```bash
update-java-alternatives -s java-1.21.0-openjdk-amd64
```

By executing this command, the system is instructed to use Java 21, i.e., the version with which BBB is currently compatible.

## Set up HTTPS

See the [installation instructions](/administration/install) on how to configure ssl on your BigBlueButton server.
