#!/bin/bash -e

case "$1" in
  remove|purge|0)
    # The bbb_whiteboard database is kept on remove so boards of a reinstall are not lost;
    # drop it by hand if the service is gone for good.
    echo "Whiteboard-Server after-remove finished"
  ;;

  upgrade|failed-upgrade|abort-install|abort-upgrade|disappear)
  ;;

  *)
    echo "postrm called with unknown argument \`$1'" >&2
    exit 1
  ;;
esac
