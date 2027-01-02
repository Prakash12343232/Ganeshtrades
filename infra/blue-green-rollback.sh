#!/usr/bin/env bash
set -euo pipefail

# Zero-downtime blue-green deployment & automated rollback script for self-hosted Nginx/Docker replicas.
# Usage: ./infra/blue-green-rollback.sh <candidate_port> <previous_port>

CANDIDATE_PORT="${1:-5002}"
PREVIOUS_PORT="${2:-5000}"
UPSTREAM_CONF="${UPSTREAM_CONF:-/etc/nginx/conf.d/ganeshtrades-upstream.conf}"
CANDIDATE_URL="http://127.0.0.1:${CANDIDATE_PORT}"

echo "Checking candidate release readiness at ${CANDIDATE_URL}/api/health/ready..."
if HEALTH_CHECK_ATTEMPTS=6 HEALTH_CHECK_INTERVAL_MS=3000 node scripts/deploy-health-check.js --url "${CANDIDATE_URL}"; then
  echo "Candidate on port ${CANDIDATE_PORT} is ready. Switching traffic..."
  cat > "${UPSTREAM_CONF}" <<EOF
upstream ganeshtrades_api_pool {
  least_conn;
  server 127.0.0.1:${CANDIDATE_PORT} max_fails=3 fail_timeout=15s;
  keepalive 64;
}
EOF
  nginx -t && nginx -s reload
  echo "Blue-green cutover succeeded."
else
  echo "Candidate failed health checks. Reverting upstream to previous healthy port ${PREVIOUS_PORT}..."
  cat > "${UPSTREAM_CONF}" <<EOF
upstream ganeshtrades_api_pool {
  least_conn;
  server 127.0.0.1:${PREVIOUS_PORT} max_fails=3 fail_timeout=15s;
  keepalive 64;
}
EOF
  nginx -t && nginx -s reload || true
  exit 1
fi
