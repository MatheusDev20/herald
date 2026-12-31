#!/usr/bin/env bash
# Builds the Lambda bundle and applies the Terraform next to this file.
#   deploy.sh          plan, ask, apply
#   deploy.sh --plan   plan only
set -euo pipefail

case "${1:-}" in
  "") action=apply ;;
  --plan) action=plan ;;
  *) echo "Unknown argument: $1 (expected --plan)" >&2; exit 1 ;;
esac

cd "$(dirname "${BASH_SOURCE[0]}")"
if [[ ! -f backend.hcl ]]; then
  echo "Missing backend.hcl. Create it with: cp backend.hcl.example backend.hcl" >&2
  exit 1
fi

pnpm --filter @herald/backend build:lambda
terraform init -input=false -backend-config=backend.hcl
terraform "$action"
if [[ "$action" == apply ]]; then
  echo "API: $(terraform output -raw api_url)"
fi
