#!/usr/bin/env bash
set -euo pipefail

# Starts the isolated rootless Batch 8 Host Rebuild Worker inside GitHub Codespaces
# (or any x86_64 Linux machine with Docker Compose v2).
# Zero secrets are stored in git or written to disk; a fresh ephemeral token is
# generated per session unless REA_REBUILD_BEARER_TOKEN is already exported.

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$REPO_ROOT"

AUTO_MODE=0
if [[ "${1:-}" == "--auto" ]]; then
  AUTO_MODE=1
fi

if [[ "$AUTO_MODE" -eq 1 && -z "${REA_REBUILD_BEARER_TOKEN:-}" ]]; then
  echo "INFO: Skipping automatic worker start because REA_REBUILD_BEARER_TOKEN is not set in Codespaces Secrets."
  echo "      Add REA_REBUILD_BEARER_TOKEN in GitHub -> Settings -> Secrets -> Codespaces for auto-start,"
  echo "      or run 'bash scripts/start-codespace-worker.sh' manually."
  exit 0
fi

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: docker is not installed or not ready yet. Wait a few seconds and retry." >&2
  exit 1
fi

export REA_REBUILD_BEARER_TOKEN="${REA_REBUILD_BEARER_TOKEN:-$(openssl rand -hex 32)}"
export REA_REBUILD_ALLOWED_ORIGIN="${REA_REBUILD_ALLOWED_ORIGIN:-https://ais-pre-q3lxnbmsmyuoe76qmrefab-234287674308.asia-east1.run.app}"

echo "Starting REA Batch 8 Host Rebuild Worker (no container RAM cap)..."
docker compose -f server/rebuild/docker-compose.yml up -d --build

echo "Waiting for /health ..."
for i in $(seq 1 30); do
  if curl -fsS http://127.0.0.1:4100/health >/tmp/rea-health.json 2>/dev/null; then
    break
  fi
  sleep 2
done

if [[ ! -s /tmp/rea-health.json ]]; then
  echo "ERROR: Worker did not respond on http://127.0.0.1:4100/health." >&2
  docker compose -f server/rebuild/docker-compose.yml logs --tail=40 >&2 || true
  exit 1
fi

cat /tmp/rea-health.json
rm -f /tmp/rea-health.json
echo ""
echo "Allowed Origin : ${REA_REBUILD_ALLOWED_ORIGIN}"
if [[ "$AUTO_MODE" -eq 1 ]]; then
  echo "Session Token  : [CONFIGURED_FROM_SECRET]"
  echo "Worker started automatically in --auto mode with allowlisted stages only."
else
  echo "Session Token  : ${REA_REBUILD_BEARER_TOKEN}"
  echo ""
  echo "Next steps in GitHub Codespaces:"
  echo "1. Open the Ports panel, verify port 4100 is forwarded, and copy its HTTPS URL."
  echo "   (Note: set visibility to Public ONLY temporarily while actively testing with"
  echo "    your phone/browser — Bearer auth still blocks unauthenticated requests with 401.)"
  echo "2. In REA Build Studio -> Host Worker Session, paste the HTTPS URL + Session Token."
  echo "3. Click Probe Toolchain, then stop the Codespace when finished to save free hours."
fi
