#!/usr/bin/env bash
# Smoke test a deployed stack: health, readiness, and (with an API key) the main flow: upload a photo of a receipt, wait until it
# is read, approve it, export it and find it in the ledger file.
# The key's company is replaced and the entry stays in its books, so use a key made for this test.
# Usage: scripts/smoke.sh <base-url> [api-key]
set -euo pipefail
cd "$(dirname "$0")/.."
BASE="${1:?usage: smoke.sh <base-url> [api-key]}"
KEY="${2:-}"
fail() { echo "SMOKE FAIL: $*" >&2; exit 1; }
status() { curl -s -o /dev/null -w '%{http_code}' "$@"; }

[ "$(status "$BASE/healthz")" = 200 ] || fail "healthz"
[ "$(status "$BASE/readyz")" = 200 ] || fail "readyz"
[ "$(status "$BASE/v1/receipts")" = 401 ] || fail "receipts were served without a key"
[ "$(status -X POST -H 'content-type: application/json' -d '{}' "$BASE/webhooks/whatsapp")" != 200 ] || fail "an unsigned webhook was accepted"

if [ -n "$KEY" ]; then
  AUTH=(-H "authorization: Bearer $KEY" -H "content-type: application/json")
  send() { curl -sf -X "$1" "$BASE$2" "${AUTH[@]}" -d @-; }
  get() { curl -sf "$BASE$1" "${AUTH[@]}"; }
  id_of() { grep -o '"id":[0-9]*' | head -1 | grep -o '[0-9]*'; }

  echo '{"name":"Atelier Durand","siren":"900000001","waPhoneNumberId":null,"employeeAccount":"467000"}' | send PUT /v1/company >/dev/null || fail "save the company"
  EMPLOYEE=$(echo '{"name":"Smoke Test","phone":"+33 6 00 00 00 01","code":"SMOKE"}' | send POST /v1/employees | id_of) || fail "add an employee"
  PHOTO="$(base64 < apps/api/demo/receipts/fuel.jpg | tr -d '\n')"
  ID=$(echo "{\"employeeId\":$EMPLOYEE,\"file\":\"$PHOTO\"}" | send POST /v1/receipts | id_of) || fail "upload a receipt"
  for _ in $(seq 1 60); do RECEIPT=$(get "/v1/receipts/$ID"); echo "$RECEIPT" | grep -q '"status":"queued"' || break; sleep 1; done
  echo "$RECEIPT" | grep -q '"total":7200' || fail "the total was not read: $RECEIPT"
  echo "$RECEIPT" | grep -q '"deduction":{"vat":960,"reason":"fuel"' || fail "80% of the fuel VAT was expected: $RECEIPT"
  echo '{"allowDuplicate":true}' | send POST "/v1/receipts/$ID/approve" | grep -q '"status":"approved"' || fail "approve the receipt"
  [ "$(status -X POST "$BASE/v1/receipts/$ID/approve" "${AUTH[@]}" -d '{}')" = 409 ] || fail "a receipt was booked twice"
  EXPORT=$(echo '{}' | send POST /v1/exports | id_of) || fail "export the entry"
  get "/v1/exports/$EXPORT/file" | grep -q "445660.*RECU-$ID.*9,60" || fail "the VAT line is not in the ledger file"
fi
echo "smoke ok: $BASE"
