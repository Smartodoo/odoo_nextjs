#!/usr/bin/env bash
# Render ../nginx.conf.example for the compose network: hostname substitution
# ONLY, so the file under test stays the real one. 127.0.0.1:8069 -> odoo:8069,
# 127.0.0.1:3100 -> next:3100. The allow/deny in /api/v1/internal/ keeps its
# 127.0.0.1 line untouched — inside the compose network the caller is another
# container, so the deny proves itself (the probe asserts the 403).
set -euo pipefail
cd "$(dirname "$0")"
sed -e 's|http://127.0.0.1:8069|http://odoo:8069|g' \
    -e 's|http://127.0.0.1:3100|http://next:3100|g' \
    ../nginx.conf.example > nginx/site.rendered.conf
echo "rendered nginx/site.rendered.conf"
