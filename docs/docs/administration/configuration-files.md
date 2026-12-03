---
id: configuration-files
slug: /administration/configuration-files
title: Configuration Files
sidebar_position: 2
description: BigBlueButton Configuration Files
keywords:
- configuration-files
---

## Overview


This document gives an overview of the BigBlueButton configuration files.

We recommend you make changes only to the override files (`/etc/bigbluebutton`) so that when you update to a newer version of BigBlueButton your configuration changes are not overwritten by the new packages.

## Local overrides for configuration settings

Many of the configuration files have local overrides so the administrator can specify the local equivalents. We recommend you make changes only to the override files (`/etc/bigbluebutton`) so that when you update to a newer version of BigBlueButton your configuration changes are not overwritten by the new packages.

| Package                                                                 | Override                                         | Notes                                                                            |
| :---------------------------------------------------------------------- | :----------------------------------------------- | -------------------------------------------------------------------------------- |
| /usr/share/bbb-web/WEB-INF/classes/bigbluebutton.properties             | /etc/bigbluebutton/bbb-web.properties            | Minimum containing general configuration (`securitySalt`, `pageTokenSecret` and `serverURL`) |
| /etc/default/bbb-web                                                    | /etc/bigbluebutton/bbb-web.env                   | Environment of the `bbb-web` service (heap size, listen address, `JDK_JAVA_OPTIONS`) |
| /usr/share/bbb-apps-akka/conf/application.conf                          | /etc/bigbluebutton/bbb-apps-akka.conf            |                                                                                  |
| /usr/share/bbb-fsesl-akka/conf/application.conf                         | /etc/bigbluebutton/bbb-fsesl-akka.conf           |                                                                                  |
| /usr/share/bigbluebutton/html5-client/private/config/settings.yml       | /etc/bigbluebutton/bbb-html5.yml                 | Arrays are merged by replacement (as of 2.4-rc-5)                                |
| /etc/default/bbb-graphql-server                                         | /etc/bigbluebutton/bbb-graphql-server.env        | It can replace any Hasura config but HASURA_GRAPHQL_ADMIN_SECRET                 |
| /usr/share/bbb-graphql-server/admin-secret                              |                                                  | Stores Hasura admin password (HASURA_GRAPHQL_ADMIN_SECRET), it can be edited     |
| /usr/share/bbb-graphql-middleware/config.yml                            | /etc/bigbluebutton/bbb-graphql-middleware.yml    |                                                                                  |
| /usr/lib/systemd/system/bbb-graphql-actions.service                     | /etc/bigbluebutton/bbb-graphql-actions.env       | Optional environment file (`KEY=VALUE`), e.g. `BBB_REDIS_HOST`, `BBB_REDIS_PORT`, `BBB_REDIS_PASSWORD` |
| /usr/share/bbb-web/WEB-INF/classes/spring/turn-stun-servers.xml         | /etc/bigbluebutton/turn-stun-servers.xml         | Replaces the original file                                                       |
| /usr/local/bigbluebutton/bbb-webrtc-sfu/config/default.yml              | /etc/bigbluebutton/bbb-webrtc-sfu/production.yml | Arrays are merged by replacement                                                 |
| /etc/bbb-webrtc-recorder/bbb-webrtc-recorder.yml                        | /etc/bigbluebutton/bbb-webrtc-recorder.yml       | Replaces the original file; `BBBRECORDER_*` variables in `/etc/default/bbb-webrtc-recorder` override single settings |
| /usr/share/livekit-server/livekit.yaml                                  | /etc/bigbluebutton/livekit.yaml                  | Merged when `livekit-server` starts; holds the API keys                          |
| /usr/share/livekit-server/livekit-sip.yaml                              | /etc/bigbluebutton/livekit-sip.yaml              | Merged when `livekit-sip` starts                                                 |
| /usr/share/bbb-shared-notes-server/config/default.yml                   | /etc/bigbluebutton/bbb-shared-notes-server.yml   |                                                  |
| /usr/local/bigbluebutton/bbb-export-annotations/config/default.json    | /etc/bigbluebutton/bbb-export-annotations/production.json (4.0 had none: edits to `config/settings.json` are lost on the upgrade) | JSON; arrays are merged by replacement           |
| /usr/local/bigbluebutton/core/scripts/bigbluebutton.yml                 | /etc/bigbluebutton/recording/recording.yml       | Top-level keys in the override replace the shipped values as a whole (for example the complete `steps` map) |
| /usr/local/bigbluebutton/core/scripts/presentation.yml                  | /etc/bigbluebutton/recording/presentation.yml    | Top-level keys in the override replace the shipped values as a whole                |
| /usr/local/bigbluebutton/core/scripts/video.yml                         | /etc/bigbluebutton/recording/video.yml           | Presets are merged by name: a preset in the override replaces the shipped preset of the same name as a whole |
| /usr/local/bigbluebutton/core/scripts/screenshare.yml                   |                                                  | No override file; replaced on upgrades of `bbb-playback-screenshare`               |
| /usr/local/bigbluebutton/bbb-transcription-controller/config/default.yml | /etc/bigbluebutton/bbb-transcription-controller/production.yml | `default.yml` is regenerated on every install and upgrade of the package |
| /usr/local/bigbluebutton/bbb-webhooks/config/default.yml                |                                                  | No override file; regenerated on every install and upgrade of `bbb-webhooks`        |
| /usr/share/bigbluebutton/nginx/*.nginx                                  | /etc/bigbluebutton/nginx/*.nginx                 | See [nginx](#nginx) below                                                          |
| /etc/cron.daily/bigbluebutton                                           | /etc/default/bigbluebutton-cron-config    | Only variables allowed in the override

An override must be readable by the user the service runs as, normally `bigbluebutton`. For the services that keep their override in a directory of its own (`bbb-webrtc-sfu`, `bbb-transcription-controller`, `bbb-export-annotations`), the directory must be listable by that user as well (mode `0755`). If it is not, the override is skipped without a message and the service runs on its defaults.

<br /><br />

For `bbb-web.properties`, the settings are name/value pair. For example, the following `bbb-web.properties` overrides the settings for `bigbluebutton.web.serverURL`, `securitySalt` (shared secret) and `pageTokenSecret` (secret of the presentation page tokens, independent from `securitySalt`).

```
#
# Use this file to override default entries in /usr/share/bbb-web/WEB-INF/classes/bigbluebutton.properties
#

bigbluebutton.web.serverURL=https://droplet-7162.meetbbb.com
securitySalt=UsanRxRk938d02cTWfAqSM9Cvin7bnzsREfqFfzpf2U
pageTokenSecret=Lh2EwB6g9mXJqP0cTzR4uVnYd8sKfA1oWQiCe5bN7G
```

This override will ensure that `bbb-web` uses the above values regardless of changes the packaging scripts make to the upgrade.

The packages generate `securitySalt` and `pageTokenSecret` once, in this file, and never change a usable value that is already set here (one that is not empty, not a `CHANGE_ME` placeholder and not the `${securitySalt}` reference shipped as `pageTokenSecret` up to 4.0.2; a `${...}` reference to an environment variable, such as `${BBB_API_SECRET}` set in `/etc/bigbluebutton/bbb-web.env`, is kept). On an upgrade from a version that kept them only in `bigbluebutton.properties`, the values in use are copied here, with one exception: up to 4.0.2 the packaged `pageTokenSecret` was `${securitySalt}`, so an upgrade from 4.0.0 to 4.0.2 generates a new, independent `pageTokenSecret`, and presentation page tokens issued before the upgrade stop validating.

Both keys must be set in this file: the packaged `bigbluebutton.properties` only holds the `CHANGE_ME_API_SECRET` and `CHANGE_ME_PAGE_TOKEN_SECRET` placeholders, and `bbb-web` refuses to start with a placeholder. A configuration-management template that writes this file must include `pageTokenSecret` as well as `securitySalt`.

Settings can also be given as `-D` system properties or environment variables. The order, highest first, is: `-D` > environment > `/etc/bigbluebutton/bbb-web.properties` > `/usr/share/bbb-web/WEB-INF/classes/bigbluebutton.properties`. An environment variable uses the key in upper case with `.` as `_` (for example `BIGBLUEBUTTON_WEB_SERVERURL` or `SECURITYSALT`), or the exact key name.

For `bbb-apps-akka` and `bbb-fsesl-akka`, the settings file are formatted as shown below. For example, the file `bbb-apps-akka.conf` overrides the settings for `/usr/share/bbb-apps-akka/conf/application.conf`.

```
// include default config from upstream
include "/usr/share/bbb-apps-akka/conf/application.conf"

// you can customize everything here. API endpoint and secret have to be changed
// This file will not be overridden by packages

services {
  bbbWebAPI="https://bbb.example.com/bigbluebutton/api"
  sharedSecret="UsanRxRk938d02cTWfAqSM9Cvin7bnzsREfqFfzpf2U"
}
```

### Using a password-protected Redis

Redis has no password by default. To require one, set `requirepass` in `/etc/redis/redis.conf` and restart `redis-server`, then set the same password in every service that connects to Redis and restart them:

| Service                    | File                                                         | Setting                                 |
| :------------------------- | :----------------------------------------------------------- | :-------------------------------------- |
| bbb-web                    | /etc/bigbluebutton/bbb-web.properties                        | `redisPassword=`                        |
| bbb-apps-akka              | /etc/bigbluebutton/bbb-apps-akka.conf                        | `redis { password="" }`                 |
| bbb-fsesl-akka             | /etc/bigbluebutton/bbb-fsesl-akka.conf                       | `redis { password="" }`                 |
| bbb-graphql-middleware     | /etc/bigbluebutton/bbb-graphql-middleware.yml                | `redis.password`                        |
| bbb-graphql-actions        | /etc/bigbluebutton/bbb-graphql-actions.env                   | `BBB_REDIS_PASSWORD=`                   |
| bbb-shared-notes-server    | /etc/bigbluebutton/bbb-shared-notes-server.yml               | `redis.password`                        |
| bbb-webrtc-sfu             | /etc/bigbluebutton/bbb-webrtc-sfu/production.yml             | `redisPassword`                         |
| Recording processing       | /etc/bigbluebutton/recording/recording.yml                   | `redis_password`                        |
| bbb-export-annotations     | /etc/bigbluebutton/bbb-export-annotations/production.json    | `redis.password`                        |
| bbb-webrtc-recorder        | /etc/bbb-webrtc-recorder/bbb-webrtc-recorder.yml             | `pubsub.adapters.redis.password`        |
| bbb-transcription-controller | /etc/bigbluebutton/bbb-transcription-controller/production.yml | `redis.password`                      |
| livekit-server             | /etc/bigbluebutton/livekit.yaml                              | `redis.password`                        |
| livekit-sip                | /etc/bigbluebutton/livekit-sip.yaml                          | `redis.password`                        |
| bbb-webhooks (if installed) | /usr/local/bigbluebutton/bbb-webhooks/config/default.yml    | `redis.password` (regenerated on package upgrades) |

## HTML5 Client

### Configuration files

For `bbb-html5.yml` the settings file are YAML formatted. Any setting in this file overrides the corresponding setting in `/usr/share/bigbluebutton/html5-client/private/config/settings.yml`, the shipped defaults, which are replaced on upgrades. Maps are merged key by key; any other value, arrays included, replaces the shipped value as a whole. The override is read when `bbb-apps-akka` starts, so restart it (`sudo systemctl restart bbb-apps-akka`) or run `sudo bbb-conf --restart` after changing the file. For example, the following `bbb-html5.yml` overrides the values for `public.kurento.screenshare.constraints.audio` to `true`.

```
public:
  kurento:
    screenshare:
      constraints:
        audio: true
```

### Log files

#### Log monitoring for server logs

The HTML5 client is a static bundle served by nginx, so it has no service of its own. The services behind it are `bbb-apps-akka`, which holds the meeting logic, and the GraphQL stack that the client talks to:

`journalctl -f -u bbb-apps-akka.service`

`SYSTEMD_LESS=FRXMK journalctl -f -u bbb-graphql-middleware.service -u bbb-graphql-server.service -u bbb-graphql-actions.service`

`bbb-apps-akka` also writes `/var/log/bbb-apps-akka/bbb-apps-akka.log`.

#### Logs sent directly from the client

To assist with monitoring and debugging, the HTML5 client can send its logs to the BigBlueButton server via the `logger` function. Here's an example of its use:

```javascript
import logger from '/imports/startup/client/logger';

logger.info({
  logCode: 'app_component_componentdidmount',
  extraInfo: { meetingId, meetingName },
}, 'User joined main room');
```

The first argument holds structured fields added to the log entry: `logCode` identifies the entry and `extraInfo` carries any additional data. The second argument is the message. Use `logger.debug`, `logger.info`, `logger.warn` or `logger.error` to choose the log level.

The client logger has two targets, `console` and `external`, configured under `public.clientLog` in `/etc/bigbluebutton/bbb-html5.yml`. Each target has its own settings:

| Name   | Target | Accepted Values                  | Description                                                                                             |
| ------ | ------ | -------------------------------- | ------------------------------------------------------------------------------------------------------- |
| enabled | both  | true / false                     | Whether the target receives logs.                                                                       |
| level  | both   | "debug", "info", "warn", "error" | The lowest log level that will be sent. Any log level higher than this will also be sent to the target. |
| enableRuntimeErrorLogging | console | true / false   | When true, the client installs global listeners to capture runtime errors, unhandled rejections, and resource load failures. |
| url    | external | -                              | The end point where logs will be sent to.                                                               |
| method | external | "POST", "PUT"                  | HTTP method used to send the logs.                                                                      |
| throttleInterval | external | milliseconds         | How often buffered log entries are sent.                                                                |
| flushOnClose | external | true / false             | Send the remaining entries when the page is closed.                                                     |
| logTag | external | string                         | When not empty, added to every log entry as `logTag`.                                                   |

The default values are:

```yaml
clientLog:
  console:
    {
      enabled: true,
      level: debug,
      enableRuntimeErrorLogging: false,
    }
  external:
    {
      enabled: false,
      level: info,
      url: https://LOG_HOST/html5Log,
      method: POST,
      throttleInterval: 400,
      flushOnClose: true,
      logTag: '',
    }
```

Notice that the `external` option is disabled by default - you can enable it on your own server after a few configuration changes.

When enabling the `external` logging output, the BigBlueButton client will POST the log events to the URL endpoint provided by `url`. `LOG_HOST` in the default value is a placeholder that nothing replaces, so set `public.clientLog.external.url` to your server's address, for example `https://bbb.example.com/html5log`. To create an associated endpoint on the BigBlueButton server for the POST request, create a file `/etc/bigbluebutton/nginx/html5-client-log.nginx` with the following contents. Its `location` must match the path in `url` exactly, including case:

```nginx
location /html5log {
    access_log /var/log/nginx/html5-client.log postdata;
    echo_read_request_body;
}
```

Then create a file in `/etc/nginx/conf.d/html5-client-log.conf` with the following contents:

```nginx
log_format postdata '$remote_addr [$time_iso8601] $request_body';
```

Next, install the full version of nginx.

```bash
$ sudo apt-get install nginx-full
```

You may also need to create the external output file and give it the appropriate permissions and ownership:

```bash
$ sudo touch /var/log/nginx/html5-client.log
$ sudo chown www-data:adm /var/log/nginx/html5-client.log
$ sudo chmod 640 /var/log/nginx/html5-client.log
```

Restart BigBlueButton with `sudo bbb-conf --restart` and launch the BigBlueButton HTML5 client in a new session. You should see the logs appearing in `/var/log/nginx/html5-client.log` as follows

```log
99.239.102.0 [2018-09-09T14:59:10+00:00] [{\x22name: .. }]
```

You can follow the logs on the server with the command

```bash
$ tail -f /var/log/nginx/html5-client.log | sed -u -e 's/\\x22/"/g' -e 's/\\x5C/\\/g'
```

Here's the log entry the example above produces:

```json
{
   "name":"clientLogger",
   "level":30,
   "logCode":"app_component_componentdidmount",
   "extraInfo":{
      "meetingId":"b1f6e9c84d0a7f35e2c6a9d1047b38f5ce21a6d4-1793665760000",
      "meetingName":"Demo Meeting"
   },
   "levelName":"info",
   "msg":"User joined main room",
   "time":"2026-11-03T00:29:28.069Z",
   "src":"e.value (https://bbb.example.com/html5client/bundle.0123456789abcdef0123.js:2:3043034)",
   "v":1,
   "userInfo":{
      "meetingId":"b1f6e9c84d0a7f35e2c6a9d1047b38f5ce21a6d4-1793665760000",
      "requesterUserId":"w_klfavdlkumj8",
      "fullname":"Demo User",
      "confname":"Demo Meeting",
      "externUserID":"w_klfavdlkumj8",
      "logoutUrl":"https://bbb.example.com",
      "sessionToken":"abcdefgh12345678",
      "clientSessionUUID":"00000000-0000-4000-8000-000000000000"
   },
   "clientBuild":"20261103T002928",
   "url":"https://bbb.example.com/html5client/",
   "userAgent":"Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.7390.37 Safari/537.36",
   "count":1
}
```

## nginx

### Configuration files

Located in `/etc/nginx/sites-enabled/bigbluebutton`

This configures nginx to use `/var/www/bigbluebutton-default/assets` as the default site. ([src](https://github.com/bigbluebutton/bigbluebutton/blob/v4.1.x-release/build/packages-template/bbb-html5/bigbluebutton.nginx)) It includes every `/etc/bigbluebutton/nginx/*.nginx` file. By default that directory holds a single entry, `include_default.nginx`, a symlink to `/usr/share/bigbluebutton/include_default.nginx`, which in turn includes the configuration of each component from `/usr/share/bigbluebutton/nginx/*.nginx`. The files under `/usr/share` are installed by the component packages and replaced on upgrades, so do not edit them:

- To add nginx configuration (a custom favicon, the locations of a [cluster proxy](/administration/cluster-proxy)), put a `*.nginx` file in `/etc/bigbluebutton/nginx/`.
- To change one of the component files, replace the `include_default.nginx` symlink with a copy of the file it points to, replace the wildcard `include` in the copy with one `include` line per component file you keep unchanged, and put your changed copy of the component file in `/etc/bigbluebutton/nginx/`. `bbb-config` leaves an existing `include_default.nginx` alone on upgrades; component files that later packages add have to be included by hand.

On a server installed by `bbb-install.sh` with the built-in TURN server, port 443 belongs to HAProxy, which terminates TLS and passes HTTP connections to nginx on ports 81 and 82 (with the PROXY protocol) and TURN connections to coturn. nginx itself listens on port 80 and on those two local ports.


### Log files

| Log                                     | Description                                                     |
| :-------------------------------------- | :-------------------------------------------------------------- |
| /var/log/nginx/bigbluebutton.access.log | Web log of access to BigBlueButton HTML pages.                  |
| /var/log/nginx/error.log                | Web log of errors generated by nginx based on browser requests. |

## bbb-web

### Configuration files

```
 /usr/share/bbb-web/WEB-INF/classes/bigbluebutton.properties
 /etc/bigbluebutton/bbb-web.properties
```

This is one of the main configuration files for BigBlueButton applications. The first file holds the shipped defaults and is replaced on upgrades; set your values in the second one, the override.

https://github.com/bigbluebutton/bigbluebutton/blob/v4.1.x-release/bigbluebutton-web/grails-app/conf/bigbluebutton.properties

### Log files

| Log                                   | Description                                                  |
| :------------------------------------ | :----------------------------------------------------------- |
| /var/log/bigbluebutton/bbb-web.log    | The bbb-web application log (API calls, meetings, presentation conversion); rotated daily, 14 days are kept. |
| `journalctl -u bbb-web`               | The service's standard output, including startup errors.     |
| /var/log/bigbluebutton                | Also contains the recording processing logs (see below).     |

## FreeSWITCH

### Configuration Files

```
/opt/freeswitch/conf/vars.xml
```

Setup host and external IP values.

```
/opt/freeswitch/conf/autoload_configs/conference.conf.xml
```

Setup voice conference properties.

```
/opt/freeswitch/conf/dialplan/default
/opt/freeswitch/conf/dialplan/public
```

## Recording

### Log files

For each workflow and meeting we have a different logfile, they come in the form: `<workflow>-<meetingId>.log`, as specified below:

| Log                      | Description                                                  |
| :----------------------- | :----------------------------------------------------------- |
| `/var/log/bigbluebutton/archive-<meetingId>.log`  | All logs for archive phase              |
| `/var/log/bigbluebutton/presentation/process-<meetingId>.log`  | All logs for process phase              |
| `/var/log/bigbluebutton/presentation/publish-<meetingId>.log`  | All logs for publish phase              |
