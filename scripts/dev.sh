#!/usr/bin/env sh
# Starts the databases, migrates, builds, then runs the API and the web app with the worker
# picked by WORKER: hermes (Node, default), iris (Elixir), both or none.
set -eu

case "${WORKER:-hermes}" in
  hermes) processes='api|hermes|web' ;;
  iris) processes='api|iris|web' ;;
  both) processes='api|hermes|iris|web' ;;
  none) processes='api|web' ;;
  *)
    echo "WORKER must be hermes, iris, both or none, got '$WORKER'" >&2
    exit 1
    ;;
esac

pnpm db:up
pnpm db:migrate
pnpm --filter @herald/shared --filter @herald/backend --filter @herald/hermes build

case "$processes" in
  *iris*) (cd apps/iris && mix deps.get --only dev >/dev/null && mix compile) ;;
esac

echo "Starting: $processes" | tr '|' ' '
exec pnpm run "/^($processes)$/"
