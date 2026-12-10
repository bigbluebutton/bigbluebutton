#!/bin/bash

. ./opts-global.sh

OPTS="$OPTS -d postgresql-16,postgresql-contrib,gnupg2,curl,apt-transport-https,ca-certificates,libgmp10,libkrb5-3,libpq5,libnuma1,unixodbc-dev,libstdc++6,libgcc-s1 -t deb"
