#!/usr/bin/env bash
# Builds the web app and uploads it. GitHub Actions runs this too, with its own credentials.
set -euo pipefail
cd "$(dirname "${BASH_SOURCE[0]}")/.."

bucket=s3://herald-web-507754063151
if [[ -n "${GITHUB_ACTIONS:-}" ]]; then profile=(); else profile=(--profile matheus); fi

pnpm build
# index.html goes last, so it never points at files that aren't there yet. Old assets stay,
# for people who still have the previous version open.
aws s3 cp dist/assets "$bucket/assets" --recursive --cache-control "public, max-age=31536000, immutable" "${profile[@]}" "$@"
aws s3 cp dist "$bucket" --recursive --exclude "assets/*" --cache-control "no-cache" "${profile[@]}" "$@"
