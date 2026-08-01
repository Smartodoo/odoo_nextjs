#!/usr/bin/env bash
# The RUNBOOK §5b probe set, repeatable. Run after `docker compose up` per the
# header of docker-compose.yml. Exits non-zero on the first broken invariant.
#
# Each probe states what a failure MEANS, because a probe whose failure needs
# archaeology is a probe nobody re-runs.
set -euo pipefail
NGINX=http://localhost:8080
ODOO=http://127.0.0.1:18069
pass() { printf 'ok   %s\n' "$1"; }
fail() { printf 'FAIL %s\n' "$1"; exit 1; }

code() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

# --- Routing split through the real nginx ---------------------------------
[ "$(code $NGINX/)" = 200 ]            || fail "/ (Next) did not answer 200"
[ "$(code $NGINX/api/health)" = 200 ]  || fail "/api/health (Next liveness)"
[ "$(code $NGINX/web/health)" = 200 ]  || fail "/web/health (Odoo liveness)"
[ "$(code $NGINX/api/v1/me)" = 200 ]   || fail "/api/v1/me (Odoo API)"
pass "routing split: /, /api/health, /web/health, /api/v1/me"

[ "$(code $NGINX/web/database/manager)" = 403 ] \
  || fail "/web/database/ is reachable — the hardening block is gone"
pass "database manager unreachable (403)"

[ "$(code -X POST $NGINX/api/v1/internal/psp/settle)" = 403 ] \
  || fail "/api/v1/internal/ reachable from outside — allow/deny broken"
pass "internal settle denied to non-loopback callers (403)"

# --- The (?!_next) exclusion ----------------------------------------------
ASSET=$(curl -s $NGINX/ | grep -oE '/_next/static/[^"]+\.js' | head -1)
[ -n "$ASSET" ] || fail "no /_next asset found on the homepage"
TYPE=$(curl -s -o /dev/null -w '%{content_type}' "$NGINX$ASSET")
case "$TYPE" in
  *javascript*) pass "(?!_next) exclusion: $ASSET served as $TYPE" ;;
  *) fail "/_next asset answered '$TYPE' — Next bundles are being proxied to Odoo" ;;
esac
[ "$(code $NGINX/website_blog/static/src/img/cover_1.jpg)" = 200 ] \
  || fail "an Odoo module asset was NOT proxied to Odoo"
pass "module assets proxied to Odoo"

# --- limit_req on the auth prefix -----------------------------------------
CODES=$(for _ in $(seq 1 12); do
  code -X POST $NGINX/api/v1/auth/login -H 'Content-Type: application/json' -d '{}'
  printf ' '
done)
case "$CODES" in
  *429*) pass "limit_req engages on /api/v1/auth/ ($CODES)" ;;
  *) fail "no 429 in 12 rapid auth POSTs ($CODES) — the zone is not applied" ;;
esac

# --- The shared throttle across REAL prefork workers ----------------------
# ORIGIN must be in this database's website_api.allowed_origins or every
# attempt 403s as origin_rejected before the throttle runs (measured — see
# RUNBOOK §5b).
ORIGIN=$NGINX bash "$(dirname "$0")/../scripts/throttle-probe.sh" $ODOO

echo
echo "all probes green — see RUNBOOK.md §5b for what each one proves"
