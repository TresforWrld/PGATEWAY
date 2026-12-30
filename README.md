<p align="center">
  <img src="assets/banner.svg" alt="PGATEWAY — Zambian mobile-money payments, confirmed automatically" width="100%">
</p>

<p align="center">
  <img alt="Status: early development" src="https://img.shields.io/badge/status-early%20development-C6A85C">
  <img alt="Zambia first" src="https://img.shields.io/badge/Zambia-first-0B1C2D">
  <img alt="Currency ZMW" src="https://img.shields.io/badge/currency-ZMW-00BFFF">
  <img alt="License MIT" src="https://img.shields.io/badge/license-MIT-7ee2a8">
</p>

<p align="center"><strong>A joint project by TresforWrld × raptor6k</strong></p>

# PGATEWAY

**Accept and confirm Zambian mobile-money payments through one simple API.**

Mobile-money payments Zambian businesses can actually trust, confirmed automatically. Not pretending to be a bank, not waiting on provider API access — solving the confirmation problem businesses have right now, with the phones and SMS they already use.

> **Status:** Early development. Zambia first, currency **ZMW**.
> **Providers:** Airtel Money (proven v1 path) · MTN MoMo · Zamtel Kwacha

---

## Why it exists

Zambian businesses sell through mobile money transactions every day, but confirming payment is manual: the customer sends a screenshot on WhatsApp, the seller squints at it, checks their SMS, matches the amount and name by eye, and hopes it isn't fake, edited, or reused. It's slow, it doesn't scale, it exposes honest businesses to fraud, and it leaves customers who have already paid waiting.

PGATEWAY automates that check. One API and a signed webhook replace the manual process — no integrating each provider separately, no checking screenshots one by one.

**What PGATEWAY is:** a mobile-money payment *confirmation* gateway.

**What it is not (yet):** it does not promise official Airtel / MTN / Zamtel API integration, payouts, or refunds today. Those are on the [roadmap](#roadmap). The design uses provider adapters, so official provider APIs can slot in later without changing the merchant-facing API.

---

## How a payment flows

<p align="center">
  <img src="assets/payment-flow.svg" alt="How a PGATEWAY payment is confirmed: customer pays, pending only, SMS amount + TID match, confirmed" width="100%">
</p>

### The tested core flow

1. The client submits their payment screenshot plus their details.
2. That creates a **pending** payment only. A screenshot never confirms a payment by itself.
3. Confirmation happens only when the Airtel Money confirmation SMS is received and matches on **both the amount and the transaction ID (TID)**.
4. Once confirmed, the customer gets a **15-minute, device-locked download window** (see [Download window](#download-window)).

Rules that make this trustworthy:

- Amount **and** TID must both match. Amount-only or TID-only matches go to `under_review` — never auto-success.
- Each TID confirms exactly one payment. A reused TID is rejected as a duplicate, so one payment can't unlock two orders.
- A screenshot alone is never proof of payment — screenshots are easy to fake or reuse. The confirmation SMS is the source of truth; the screenshot and TID are matched against it.

### The API flow

1. The merchant creates a payment via the API (amount, customer phone, reference, callback URL).
2. PGATEWAY returns a payment ID, the merchant's receiving number for the chosen provider, and an expiry time.
3. The customer sends the money from their phone and approves with their PIN in their provider's own flow. **PGATEWAY never sees or asks for the PIN.**
4. The customer submits proof: transaction ID and/or payment screenshot.
5. PGATEWAY matches the proof against the incoming confirmation SMS — amount, transaction reference, sender number, timestamp.
6. On a confident match, the status becomes `successful` and the merchant receives a signed webhook. Uncertain cases go to manual review instead of auto-approving.

---

## Supported providers

| Provider | Currency | Collections confirmation (v1) | Payouts / disbursements | Refunds |
|---|---|---|---|---|
| Airtel Money | ZMW | ✅ Proven path | Planned | Planned |
| MTN MoMo | ZMW | Same pattern, once SMS formats are tested | Planned | Planned |
| Zamtel Kwacha | ZMW | Same pattern, once SMS formats are tested | Planned | Planned |

Airtel Money is the proven v1 path from testing. MTN MoMo and Zamtel Kwacha follow the same screenshot + SMS pattern once their SMS formats are tested — they are not claimed as equally proven today.

### Zambia specifics

- Phone numbers are `+260` followed by 9 digits. Prefix hints: Airtel 097/077/057, MTN 096/076, Zamtel 095/075. A prefix is a hint only — never hard-reject an unlisted prefix, and never auto-assign a provider from the prefix alone; the customer confirms their provider.
- Amounts display in ZMW but are stored and compared as **ngwee integers** (K1 = 100 ngwee). The API is explicit about the unit.
- Provider limits and fees are configuration, never hardcoded — merchants confirm the current limits with their provider.
- The name in a confirmation SMS may not match the payer (agent transactions, paying for someone else, truncation). Match on reference + amount + number + time window, not on name alone.

---

## SMS ingestion

PGATEWAY v1 is a hosted, multi-merchant service: a merchant gets an account and API key, adds PGATEWAY to their site, and their customers pay to the merchant's own receiving number and get confirmation without manual screenshot checking. The same code can later ship as a single-merchant self-hosted edition.

Confirmation SMS reach PGATEWAY through a small **Android companion app** on the merchant's phone, where their receiving number already lives. It forwards only messages from an allowlist of provider sender IDs, each signed with a per-device key held in the Android Keystore (timestamp + nonce, tenant-bound, revocable), queues offline, and reports heartbeat/last-seen status. Devices are enrolled by pairing to the merchant account, and onboarding includes a test-SMS check before going live. Account balances in provider SMS are redacted on-device and are never forwarded or stored; PINs and OTPs are never asked for or stored. PGATEWAY then applies the fixed rules: amount + TID match confirms, partial matches go to `under_review`, duplicate TIDs are rejected. Manual TID/screenshot review is a fallback only and never auto-confirms.

Distribution as a **direct APK first** is Tresfor's choice, pending confirmation from raptor6k (Raptor SX Digital); a Google Play release (which needs an SMS Permissions Declaration) would come later. If confirmed, release APKs use a dedicated signing key under agreed custody with a published certificate fingerprint, updates come through a signed feed with signature verification, and onboarding warns merchants about Android unknown-source/Play Protect prompts and to install only from the official download page. Full reasoning, including the rejected modem/SIM-per-merchant route: [ADR 0001](docs/decisions/0001-multi-merchant-and-sms-ingestion.md).

---

## Download window

For digital goods, confirmation unlocks delivery:

- On confirmation, the customer gets a **15-minute download window**.
- The clock starts at confirmation, not at submission.
- The download link is **device-locked**: a forwarded link should not work on another device.
- If the window expires, the merchant can reissue it.

---

## API sketch

> **Design being built toward — not live yet.** This is the target API design; endpoints are not yet available to call. Shapes may change before v1 is frozen.

| Endpoint | Purpose |
|---|---|
| `POST /v1/payments` | Create a payment |
| `GET /v1/payments/{id}` | Check payment status |
| `POST /v1/payments/{id}/proof` | Submit transaction ID and/or screenshot |
| `GET /v1/transactions` | List transactions (filter by status, provider, date, reference) |

Payouts and refunds are planned only — not live endpoints.

### Create a payment

```http
POST /v1/payments
Authorization: Bearer <PGATEWAY_API_KEY>
Idempotency-Key: order-1042
Content-Type: application/json

{
  "amount_ngwee": 15000,
  "currency": "ZMW",
  "provider": "airtel",
  "customer_phone": "+260970000001",
  "reference": "order-1042",
  "callback_url": "https://your-shop.example/webhooks/pgateway",
  "expires_in_minutes": 30
}
```

```json
{
  "id": "pay_01H...",
  "status": "pending",
  "amount_ngwee": 15000,
  "currency": "ZMW",
  "provider": "airtel",
  "receiving_number": "+260970000002",
  "reference": "order-1042",
  "expires_at": "2026-12-29T12:30:00Z"
}
```

### Payment states

```text
pending → proof_submitted → successful
                          ↘ failed
                          ↘ expired
                          ↘ under_review
```

### Idempotency

- Send an `Idempotency-Key` when creating a payment; retrying with the same key returns the original payment instead of creating a duplicate.
- Provider transaction references are unique: one TID confirms exactly one payment.
- Submitting duplicate proof returns the existing result.

### Error codes

Every error returns a machine-readable code and a human-readable message.

| Code | Meaning |
|---|---|
| `invalid_phone` | Phone number is not a valid Zambian number |
| `unsupported_provider` | Provider not supported for this payment |
| `amount_mismatch` | Proof amount does not match the payment amount |
| `duplicate_transaction` | Transaction ID already used to confirm a payment |
| `payment_expired` | Payment window expired before confirmation |
| `proof_unreadable` | Screenshot/proof could not be read |
| `no_matching_confirmation` | No confirmation SMS matches the proof |
| `unauthorized` | Missing or invalid API key |
| `rate_limited` | Too many requests — slow down and retry |

---

## Webhooks

*(Design being built toward — not live yet.)* PGATEWAY will notify your `callback_url` when a payment changes state:

| Event | When |
|---|---|
| `payment.successful` | Payment confirmed (amount + TID matched) |
| `payment.failed` | Payment failed |
| `payment.expired` | Payment window expired unconfirmed |
| `payment.under_review` | Match was uncertain — needs manual review |

Webhook rules:

- Payloads are **HMAC-signed** with your webhook secret — verify the signature before trusting an event.
- Each event carries an event ID and timestamp; use them to reject replays and duplicates.
- Failed deliveries are retried with backoff.
- Respond `200` quickly, then process asynchronously.
- Before shipping high-value orders, re-check the status via `GET /v1/payments/{id}`.

### Signature specification

Every webhook request carries this header:

```http
X-PGATEWAY-Signature: t=<unix_timestamp>,v1=<hex_hmac_sha256>
```

- `v1` is the lowercase hex **HMAC-SHA256** of the string `<unix_timestamp>.<raw_request_body>`, keyed with your webhook secret.
- Verify against the **raw** body bytes, before any JSON parsing or re-serialisation.
- Compare signatures in constant time.
- Reject events whose timestamp is more than **5 minutes** from your server time, to limit replay attacks.
- Deduplicate on the event `id`: the same event may be delivered more than once.

Example event payload:

```json
{
  "id": "evt_01H...",
  "type": "payment.successful",
  "created_at": "2026-12-29T12:30:00Z",
  "data": {
    "payment_id": "pay_01H...",
    "status": "successful",
    "amount_ngwee": 15000,
    "currency": "ZMW",
    "provider": "airtel",
    "reference": "order-1042"
  }
}
```

Webhook secrets should be rotatable: during rotation, accept signatures from both the old and new secret for a short overlap window, then retire the old secret.

---

## Failure reasons

| Situation | Result |
|---|---|
| Wrong amount paid | `amount_mismatch` → `under_review` |
| Paid to wrong number/provider | `no_matching_confirmation` |
| Payment window expired | `payment_expired` → `expired` |
| Reused transaction ID | `duplicate_transaction`, rejected |
| Screenshot matches no SMS | `no_matching_confirmation` → `under_review` |
| Confirmation SMS delayed or never received | Stays `pending` until expiry, then `expired` |
| Paid from a different number than declared | `under_review` for manual check |

Each failure returns a status, an error code, and a clear next step for the customer or merchant.

---

## Reconciliation

A daily reconciliation export compares payments against confirmation SMS:

- Matched payments
- Unmatched confirmation SMS (money received, no payment claimed it)
- Unmatched payments (claimed, never confirmed)
- Amount mismatches

Nothing should silently disappear — every kwacha is either matched or explained.

---

## Security

- **Never ask for, log, or store PINs or OTPs.** Customers approve payments only inside their provider's own flow.
- Secrets live in environment variables only — never in code, never in this repo.
- HTTPS everywhere.
- Verify webhook signatures; treat SMS and callbacks as untrusted until matched.
- Redact balances and full names from logs; restrict access to proof images.
- Proof screenshots are auto-deleted after a retention period.
- Proof submission is rate-limited to prevent transaction-ID guessing.

---

## Quick start

```bash
# Environment (placeholders only — never commit real values)
PGATEWAY_API_KEY=your_api_key_here
WEBHOOK_SECRET=your_webhook_secret_here
AIRTEL_RECEIVING_NUMBER=+260970000002
MTN_RECEIVING_NUMBER=+260960000000
ZAMTEL_RECEIVING_NUMBER=+260950000000
DATABASE_URL=postgres://user:password@localhost:5432/pgateway
```

Worked example:

1. **Create** — `POST /v1/payments` with amount, provider, phone, reference, callback URL. You get a payment ID and the receiving number to show the customer.
2. **Customer pays** — they send mobile money to the receiving number and approve with their PIN in their provider's flow.
3. **Proof** — the customer submits the transaction ID and/or screenshot via `POST /v1/payments/{id}/proof`.
4. **Confirmation** — PGATEWAY matches amount + TID against the confirmation SMS.
5. **Webhook** — your server receives a signed `payment.successful` event; verify the signature, then deliver the order (or unlock the 15-minute download window).

---

## Testing / sandbox

Sandbox mode simulates the full flow with fake confirmation SMS — no real money moves. Scenarios covered:

- Successful confirmation (amount + TID match)
- Amount mismatch → `under_review`
- Duplicate TID → rejected
- Expired payment window
- Screenshot with no matching SMS

Use sandbox examples only in issues, tests, and documentation.

---

## Roadmap

1. **Zambia, ZMW** — screenshot + SMS confirmation (v1). Airtel Money first; MTN MoMo and Zamtel Kwacha as their SMS formats are tested.
2. **Official provider APIs** where access allows — USSD push / prompt-to-pay and direct status checks, behind provider adapters so the merchant API doesn't change.
3. **Payouts and refunds** once a provider route genuinely supports them.
4. **Other countries and providers** after Zambia works well.

---

## Regulatory note

PGATEWAY is a payment confirmation tool, not a bank or a licensed payment institution. It does not hold customer funds. Before holding or moving other people's money at scale, get proper legal and regulatory advice, including from the Bank of Zambia.

---

## Contributing

PGATEWAY is built jointly by Tresfor / ANICADE TECH and Nkandu (raptor6k). Joint work is credited to both sides, including co-author credit in commit messages where we have genuinely built something together.

Contributions are welcome. Please:

- Never commit real credentials, customer screenshots, or real SMS data — sandbox examples only.
- Keep provider-specific logic behind provider adapters.
- Add tests for matching rules (amount + TID, duplicates, expiry) with any change to confirmation logic.

## License

MIT — see [LICENSE](LICENSE).
