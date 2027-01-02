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

if [[ "${REA_REBUILD_ALLOWED_ORIGIN:-}" == "*" ]]; then
  echo "ERROR: REA_REBUILD_ALLOWED_ORIGIN must not be '*' (use an exact HTTPS origin)." >&2
  exit 1
fi
export REA_REBUILD_ALLOWED_ORIGIN="${REA_REBUILD_ALLOWED_ORIGIN:-}"

if ! command -v docker >/dev/null 2>&1; then
  echo "ERROR: docker is not installed or not ready yet. Wait a few seconds and retry." >&2
  exit 1
fi

GENERATED_EPHEMERAL_TOKEN=0
if [[ -z "${REA_REBUILD_BEARER_TOKEN:-}" ]]; then
  REA_REBUILD_BEARER_TOKEN="$(openssl rand -hex 32)"
  GENERATED_EPHEMERAL_TOKEN=1
fi
export REA_REBUILD_BEARER_TOKEN

SIGNING_ENABLED=0
if [[ -n "${REA_SIGNING_KEYSTORE_HOST_PATH:-}" ]]; then
  if [[ ! -f "${REA_SIGNING_KEYSTORE_HOST_PATH}" ]]; then
    echo "ERROR: REA_SIGNING_KEYSTORE_HOST_PATH does not exist or is not a file: ${REA_SIGNING_KEYSTORE_HOST_PATH}" >&2
    exit 1
  fi
  SIGNING_PASS_VAR="${REA_SIGNING_PASSWORD_ENV_VAR:-REA_SIGNING_KS_PASS}"
  if [[ -z "${!SIGNING_PASS_VAR:-}" ]]; then
    echo "ERROR: ${SIGNING_PASS_VAR} must be set when REA_SIGNING_KEYSTORE_HOST_PATH is provided." >&2
    exit 1
  fi
  SIGNING_PROFILE_ID="${REA_SIGNING_PROFILE_ID:-debug}"
  SIGNING_KEY_ALIAS="${REA_SIGNING_KEY_ALIAS:-rea-debug}"
  if [[ ! "$SIGNING_PROFILE_ID" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$ ]]; then
    echo "ERROR: Invalid REA_SIGNING_PROFILE_ID format." >&2
    exit 1
  fi
  if [[ ! "$SIGNING_KEY_ALIAS" =~ ^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$ ]]; then
    echo "ERROR: Invalid REA_SIGNING_KEY_ALIAS format." >&2
    exit 1
  fi
  if [[ ! "$SIGNING_PASS_VAR" =~ ^[A-Z][A-Z0-9_]{1,63}$ ]]; then
    echo "ERROR: Invalid REA_SIGNING_PASSWORD_ENV_VAR format." >&2
    exit 1
  fi
  if [[ -z "${REA_SIGNING_PROFILES_JSON:-}" || "${REA_SIGNING_PROFILES_JSON}" == "[]" ]]; then
    export REA_SIGNING_PROFILES_JSON="[{\"profileId\":\"${SIGNING_PROFILE_ID}\",\"keystorePath\":\"/run/secrets/rea-signing.jks\",\"keyAlias\":\"${SIGNING_KEY_ALIAS}\",\"passwordEnvVar\":\"${SIGNING_PASS_VAR}\",\"v1SigningEnabled\":true,\"v2SigningEnabled\":true,\"v3SigningEnabled\":true}]"
  fi
  SIGNING_ENABLED=1
fi

echo "Starting REA Batch 8 Host Rebuild Worker (3072m container RAM limit)..."
if [[ "$SIGNING_ENABLED" -eq 1 ]]; then
  docker compose -f server/rebuild/docker-compose.yml -f server/rebuild/docker-compose.signing.yml up -d --build --force-recreate
else
  docker compose -f server/rebuild/docker-compose.yml up -d --build --force-recreate
fi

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

HEALTH_BODY="$(cat /tmp/rea-health.json)"
rm -f /tmp/rea-health.json
echo "$HEALTH_BODY"
echo ""
if [[ "$HEALTH_BODY" != *'"apktoolUsesSystemAapt":true'* ]]; then
  echo "ERROR: Worker on port 4100 is still missing apktoolUsesSystemAapt:true (--aapt fix for noexec /tmp)." >&2
  echo "       Run 'git pull', then 'docker compose -f server/rebuild/docker-compose.yml down && bash scripts/start-codespace-worker.sh'." >&2
  exit 1
fi
if [[ -n "${REA_REBUILD_ALLOWED_ORIGIN}" ]]; then
  echo "Allowed Origin : ${REA_REBUILD_ALLOWED_ORIGIN}"
else
  echo "Allowed Origin : not set (server-to-server proxy only; set REA_REBUILD_ALLOWED_ORIGIN for direct browser access)"
fi
if [[ "$SIGNING_ENABLED" -eq 1 ]]; then
  echo "Signing Profile: configured (${SIGNING_PROFILE_ID:-custom}, password hidden)"
else
  echo "Signing Profile: not configured (set REA_SIGNING_KEYSTORE_HOST_PATH + REA_SIGNING_KS_PASS to enable SIGN_APK)"
fi
if [[ "$AUTO_MODE" -eq 1 ]]; then
  echo "Session Token  : [CONFIGURED_FROM_SECRET]"
  echo "Worker started automatically in --auto mode with allowlisted stages only."
else
  echo "Session Token  : ${REA_REBUILD_BEARER_TOKEN}"
  if [[ "$GENERATED_EPHEMERAL_TOKEN" -eq 1 ]]; then
    echo "NOTE: A new ephemeral Session Token was generated — update REA_REBUILD_BEARER_TOKEN in your backend/Build Studio if it changed."
  fi
  echo ""
  echo "Next steps in GitHub Codespaces:"
  echo "1. Open the Ports panel, verify port 4100 is forwarded, and copy its HTTPS URL."
  echo "   (Note: set visibility to Public ONLY temporarily while actively testing with"
  echo "    your phone/browser — Bearer auth still blocks unauthenticated requests with 401.)"
  echo "2. In REA Build Studio -> Host Worker Session, paste the HTTPS URL + Session Token."
  echo "3. Click Probe Toolchain, then stop the Codespace when finished to save free hours."
fi
