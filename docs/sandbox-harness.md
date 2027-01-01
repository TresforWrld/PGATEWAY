# PGATEWAY sandbox harness + confirmation core

Built by TresforWrld × raptor6k (joint project). Pushed 2027-01-01 as
PR #3 (branch `feat/sandbox-harness`) for joint review; PR #2 untouched.
Merge waits for written Lipila/Lenco answers and joint sandbox tests.

## What exists

Zero-dependency Node (>=18). `npm test` — 14/14 passing.

- `src/confirmation.js` — provider-agnostic core. Screenshot never
  confirms; SMS fallback needs amount **and** TID (partial →
  `under_review`); TID single-use; wrong aggregator amount →
  `under_review`; `successful` ≠ `settled` (separate axes); idempotent
  webhook application; reconciliation by `operatorTransactionId`.
- `src/keys.js` — BYO-aggregator key validation: Lipila `lsk_` test /
  `lpk_` live, live key refused in test mode and vice versa.
- `src/providers.js` — Lenco `X-Lenco-Signature` HMAC-SHA512 over exact
  raw bytes (`webhook_hash_key = SHA256(api token)`, hex/raw key encoding
  configurable); Lipila callback treated as hint only, always re-query
  `check-status?referenceId=` before applying state; both ack fast (202).
  Lenco `pay-offline`, fee/bearer, `reasonForFailure`, settlement status
  normalized.
- `src/mocks.js` — mock Lipila (test numbers 0977000001 success /
  …0002 failure / …0003 pending, unsigned hint callback) and mock Lenco
  (pay-offline → signed successful webhook, settlement pending) servers.
- `src/phones.js` — Airtel 097/077/057, MTN 096/076, Zamtel 095/075
  prefix hints only, never hard-reject.

## What plugs in when written answers arrive

1. Lipila signing/retries: if signing is confirmed, verify callback
   signature in `makeWebhookHandlers.lipila` before the re-query
   (re-query stays as belt-and-braces until proven).
2. Lenco signed-bytes answer: set `lencoKeyEncoding` ('hex' | 'raw') and
   confirm raw-body vs re-serialized JSON against real sandbox webhook.
3. Fees/settlement batching: fee/bearer already captured per collection;
   add settlement-batch reconciliation once terms are written.
4. KYC/split/refunds: merchant onboarding fields + refund endpoint only
   after written terms; nothing assumed here.
5. Real sandbox keys: swap mock base URLs for `dashboard.lipila.dev` /
   Lenco sandbox, run Airtel/MTN/Zamtel collection+webhook+status,
   then update PR #2 jointly.
