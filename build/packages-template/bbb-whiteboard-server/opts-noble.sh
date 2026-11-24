#!/bin/bash

. ./opts-global.sh

# A static Go binary: no runtime dependency beside the database and the akka-apps channel.
OPTS="$OPTS -t deb -d postgresql-16,redis-server"
