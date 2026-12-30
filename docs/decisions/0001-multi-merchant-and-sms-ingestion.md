# ADR 0001: Multi-merchant hosted v1 and SMS ingestion

- **Status:** Accepted — pending review in this pull request
- **Date:** 2026-12-30
- **Deciders:** Tresfor / ANICADE TECH (TresforWrld) and Nkandu (raptor6k)
- **Credit:** Joint decision, built together by TresforWrld × raptor6k

## Context

PGATEWAY is a Zambia-first mobile-money payment *confirmation* gateway
(Airtel Money proven v1 path; MTN MoMo and Zamtel Kwacha to follow once
their SMS formats are tested). Merchants need to add PGATEWAY to their
own sites so their customers can pay by mobile money and get a reliable
confirmation without manual screenshot checking.

The tested confirmation rules are fixed and are not changed by this
decision:

- A payment screenshot plus customer details creates a **pending**
  payment only. A screenshot never confirms a payment by itself.
- Confirmation requires the provider confirmation SMS matching **both**
  the amount and the transaction ID (TID).
- Amount-only or TID-only matches go to `under_review` — never
  auto-success.
- Each TID confirms exactly one payment; a reused TID is rejected as a
  duplicate.
- On confirmation, the customer gets a 15-minute, device-locked
  download window for digital goods.

Two open questions needed settling before building: (1) hosted
multi-merchant versus single-merchant self-hosted first, and (2) how
each merchant's confirmation SMS reliably reaches PGATEWAY, authenticated
against fake-SMS injection.

## Decision 1: Multi-merchant hosted is the primary v1

PGATEWAY v1 is **one hosted, multi-merchant deployment**:

- A merchant signs up for an account, gets an API key, and integrates
  PGATEWAY into their site. They do not run their own server or SMS
  infrastructure.
- Each merchant configures their own receiving number(s) per provider.
- Tenant isolation is mandatory: one merchant's payments, API keys,
  webhook secrets, devices and confirmation SMS must never be visible
  to or usable by another merchant.
- Fraud rules, duplicate-TID rejection, amount + TID matching,
  `under_review` handling and provider SMS format changes are fixed
  centrally and reach every merchant at once.
- Merchants receive signed webhooks (see the webhook signature
  specification in the README).

The codebase is architected so the **same code can later ship as a
single-merchant self-hosted edition**. Self-hosted is a later packaging
of the same core, not a separate product or a fork.

### Rejected: single-merchant self-hosted first

Rejected as the *first* release because every merchant would have to run
and secure their own server and SMS ingestion, updates and fraud fixes
would reach merchants unevenly, and onboarding would be far heavier than
"get an API key and integrate". It remains on the roadmap as a later
edition of the same code.

## Decision 2: Merchant Android companion forwarder for SMS ingestion

Each merchant's receiving number stays on the merchant's own phone.
A small **Android companion app** on that phone forwards confirmation
SMS to PGATEWAY:

- It forwards **only** provider-sender confirmation messages — not the
  merchant's other SMS.
- Every forwarded message is **signed with a per-device key**, including
  a timestamp and nonce, bound to that merchant's tenant. Device keys
  are revocable, and replayed or stale submissions are rejected.
- It queues messages **offline** and sends them when connectivity
  returns, so a network drop does not lose a confirmation.
- It reports **heartbeat / last-seen** status so a merchant (and
  PGATEWAY) can tell the forwarder is alive before a customer pays.
- PGATEWAY still applies the fixed rules on arrival: amount + TID match
  confirms, partial matches go to `under_review`, duplicate TIDs are
  rejected. A forwarded SMS is evidence to match, never an automatic
  confirmation on its own.
- PINs and OTPs are never asked for, logged or stored, in the companion
  app or anywhere else.

### Distribution: direct APK first, Play later

The companion app is distributed as a **direct APK first**. Google Play
restricts `RECEIVE_SMS` / `READ_SMS` to default SMS handlers or declared
exceptions; SMS-based financial transactions is an exception category
that needs a Permissions Declaration. Shipping direct first avoids
blocking v1 on that review. A Play release with the Permissions
Declaration is a later step once the flow is proven with real merchants.

### Rejected: dedicated modem/SIM per merchant

Rejected for hosted v1: it does not scale across merchants, and it
creates SIM custody problems (PGATEWAY holding merchants' SIMs, numbers
and balances). It may suit a future self-hosted edition, where the
merchant controls their own hardware.

### Fallback only: manual TID/screenshot review

Manual review of a submitted TID or screenshot is a **fallback only**,
for cases where no confirmation SMS arrives. It never auto-confirms:
a screenshot alone is not proof of payment.

## Consequences

- Merchant onboarding is: account → API key → receiving numbers →
  install companion app → integrate checkout/webhooks.
- PGATEWAY operates one deployment and carries the uptime, security and
  tenant-isolation responsibility for all merchants.
- The companion app becomes a critical component: signing, offline
  queueing, heartbeat and key revocation must be built and tested
  before real merchants depend on it.
- Direct-APK distribution means PGATEWAY owns update delivery for the
  companion app until a Play release exists.
- Next build step after this decision lands: the hosted core (merchant
  accounts, API keys, payments, matching, webhooks) plus the companion
  forwarder, tested end to end on the proven Airtel Money path first.
