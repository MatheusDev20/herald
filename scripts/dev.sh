#!/usr/bin/env sh
# Starts the databases, migrates, builds, then runs the API and the web app with the worker
# picked by WORKER: node (default), elixir, both or none.
set -eu

case "${WORKER:-node}" in
  node) processes='api|worker|web' ;;
  elixir) processes='api|worker:ex|web' ;;
  both) processes='api|worker|worker:ex|web' ;;
  none) processes='api|web' ;;
  *)
    echo "WORKER must be node, elixir, both or none, got '$WORKER'" >&2
    exit 1
    ;;
esac

pnpm db:up
pnpm db:migrate
pnpm --filter @herald/backend build

case "$processes" in
  *worker:ex*) (cd apps/worker-ex && mix deps.get --only dev >/dev/null && mix compile) ;;
esac

echo "Starting: $processes" | tr '|' ' '
exec pnpm run "/^($processes)$/"
