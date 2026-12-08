#!/usr/bin/env bash
# Deploy the API with settings injected from Infisical.
# Usage: deploy/run.sh
# Needs INFISICAL_PROJECT_ID, from the environment or from a gitignored .env in the repo root.
set -euo pipefail
cd "$(dirname "$0")/.."
if [ -z "${INFISICAL_PROJECT_ID:-}" ] && [ -f .env ]; then
  INFISICAL_PROJECT_ID=$(grep -E '^INFISICAL_PROJECT_ID=' .env | cut -d= -f2- || true)
fi
: "${INFISICAL_PROJECT_ID:?set INFISICAL_PROJECT_ID (env or .env)}"
exec infisical run --projectId "$INFISICAL_PROJECT_ID" --env "${INFISICAL_ENV:-prod}" --silent -- node deploy/deploy.mjs
