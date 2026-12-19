#!/bin/sh
# Runs lydrad as PUID:PGID so the NAS user owns /data. Never prints the environment or a token.
set -eu
PUID="${PUID:-1000}"
PGID="${PGID:-1000}"
if [ "$(id -u)" = 0 ]; then
  mkdir -p /data /data/home
  # A recursive chown on every start is slow on a big store: only when a top folder differs.
  if [ "$(stat -c '%u:%g' /data)" != "$PUID:$PGID" ] || [ "$(stat -c '%u:%g' /data/home)" != "$PUID:$PGID" ]; then
    chown -R "$PUID:$PGID" /data
  fi
  exec setpriv --reuid="$PUID" --regid="$PGID" --clear-groups --no-new-privs --inh-caps=-all "$@"
fi
exec "$@"
