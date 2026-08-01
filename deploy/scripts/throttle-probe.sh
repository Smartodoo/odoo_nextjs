#!/usr/bin/env bash
#
# Prove the per-account login throttle is SHARED between Odoo processes.
#
# Usage: [ORIGIN=<allowed origin>] throttle-probe.sh [base_url ...]
#        (defaults: two local processes; ORIGIN=http://127.0.0.1:3100)
#
# ORIGIN must be a value in website_api.allowed_origins for the TARGET
# database, or every attempt 403s as origin_rejected before the throttle ever
# runs and the probe is vacuous. Found live during the compose shakedown:
# the hardcoded dev Origin made six attempts read as "throttled" while the
# counter stayed at zero.
#
# Attempts are spread round-robin across the given bases. With the pre-Slice-5b
# module-level dict each process kept its own counter, so five attempts split
# two ways never reached MAX_FAILURES anywhere and the sixth was still a 401.
# With the shared table the sixth is 403 login_throttled no matter which
# process serves it.
#
# The CSRF cookie is seeded per base with a safe GET FIRST. Without that every
# POST answers 403 csrf_failed and the probe "passes" while the throttle never
# runs at all - the vacuous-guard trap recorded in CLAUDE.md. Note the two 403s
# are then indistinguishable, which is exactly why the seeding is asserted.
set -euo pipefail

BASES=("$@")
[ ${#BASES[@]} -gt 0 ] || BASES=("http://127.0.0.1:8069" "http://127.0.0.1:8070")

LOGIN="throttle-probe@example.com"
ORIGIN="${ORIGIN:-http://127.0.0.1:3100}"
TMPDIR_=$(mktemp -d)
trap 'rm -rf "$TMPDIR_"' EXIT

declare -a JARS TOKENS
for i in "${!BASES[@]}"; do
  jar="$TMPDIR_/jar$i"
  curl -s -o /dev/null -c "$jar" "${BASES[$i]}/api/v1/me"
  token=$(awk '/csrf_token/ {print $7}' "$jar")
  [ -n "$token" ] || { echo "FAIL: no csrf_token cookie from ${BASES[$i]}"; exit 1; }
  JARS[$i]="$jar"; TOKENS[$i]="$token"
done

echo "bases: ${BASES[*]}"
for n in $(seq 0 5); do
  i=$(( n % ${#BASES[@]} ))
  code=$(curl -s -o /dev/null -w '%{http_code}' \
    -b "${JARS[$i]}" -X POST "${BASES[$i]}/api/v1/auth/login" \
    -H 'Content-Type: application/json' \
    -H "X-CSRF-Token: ${TOKENS[$i]}" \
    -H "Origin: $ORIGIN" \
    -d "{\"login\":\"$LOGIN\",\"password\":\"wrong\"}")
  printf 'attempt %d -> %s (%s)\n' "$((n+1))" "$code" "${BASES[$i]}"
done
