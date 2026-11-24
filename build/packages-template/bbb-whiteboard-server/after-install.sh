#!/bin/bash -e

case "$1" in
  configure|upgrade|1|2)

  # Database role and database are created once and never dropped: an upgrade must keep the boards of
  # running meetings and of ended meetings not yet archived. The server applies its own migrations.
  runuser -u postgres -- psql -tc "SELECT 1 FROM pg_roles WHERE rolname='bbb_whiteboard'" | grep -q 1 || \
    runuser -u postgres -- psql -c "CREATE USER bbb_whiteboard WITH PASSWORD 'bbb_whiteboard'"
  runuser -u postgres -- psql -tc "SELECT 1 FROM pg_database WHERE datname='bbb_whiteboard'" | grep -q 1 || \
    runuser -u postgres -- psql -c "CREATE DATABASE bbb_whiteboard OWNER bbb_whiteboard"

  if [ ! -f /.dockerenv ]; then
    systemctl enable bbb-whiteboard-server.service
    systemctl daemon-reload
    reloadService nginx
  fi

  startService bbb-whiteboard-server.service || echo "bbb-whiteboard-server service could not be registered or started"

  echo "Whiteboard-Server after-install finished"
  ;;

  abort-upgrade|abort-remove|abort-deconfigure)
  ;;

  *)
    echo "postinst called with unknown argument \`$1'" >&2
    exit 1
  ;;
esac
