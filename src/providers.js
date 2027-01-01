'use strict';
const crypto = require('node:crypto');
const { validateAggregatorKey } = require('./keys');

/**
 * Lenco webhook verification (public docs, via Wally 2027-01-01):
 * X-Lenco-Signature = HMAC-SHA512 over the EXACT raw bytes,
 * webhook_hash_key = SHA256(API token).
 * Open question for sandbox: hex vs raw digest as HMAC key, and whether
 * signed bytes are raw body (PHP example) or JSON.stringify(body) (Node
 * example). We verify raw bytes first; `keyEncoding` is configurable so
 * the sandbox answer plugs in without code changes.
 */
function lencoWebhookHashKey(apiToken, keyEncoding = 'hex') {
  const digest = crypto.createHash('sha256').update(apiToken).digest();
  return keyEncoding === 'raw' ? digest : digest.toString('hex');
}
function verifyLencoSignature(rawBody, signatureHex, apiToken, keyEncoding = 'hex') {
  if (!rawBody || !signatureHex || !apiToken) return false;
  const expected = crypto.createHmac('sha512', lencoWebhookHashKey(apiToken, keyEncoding))
    .update(rawBody).digest('hex');
  const a = Buffer.from(expected), b = Buffer.from(String(signatureHex).toLowerCase());
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}
function signLencoForTest(rawBody, apiToken, keyEncoding = 'hex') {
  return crypto.createHmac('sha512', lencoWebhookHashKey(apiToken, keyEncoding))
    .update(rawBody).digest('hex');
}

/** Normalize a Lenco collection object into a core event. */
function normalizeLenco(ev) {
  const d = ev.data || ev;
  const statusMap = {
    'pay-offline': 'pay_offline', pending: 'pending',
    successful: 'successful', failed: 'failed',
  };
  return {
    reference: d.reference || d.merchantReference,
    status: statusMap[d.status] || d.status,
    amountNgwee: Number.isInteger(d.amountNgwee) ? d.amountNgwee
      : (d.amount != null ? Math.round(Number(d.amount) * 100) : undefined),
    feeNgwee: d.fee != null ? Math.round(Number(d.fee) * 100) : undefined,
    feeBearer: d.bearer || d.feeBearer,
    operatorTransactionId: d.operatorTransactionId,
    reasonForFailure: d.reasonForFailure,
    settlementStatus: d.settlementStatus, // 'pending' | 'settled', separate axis
    tid: d.operatorTransactionId,
  };
}

/** Normalize a Lipila status re-query response into a core event. */
function normalizeLipila(d) {
  const statusMap = {
    successful: 'successful', success: 'successful', completed: 'successful',
    failed: 'failed', failure: 'failed', pending: 'pending',
  };
  const raw = String(d.status || '').toLowerCase();
  return {
    reference: d.referenceId || d.reference,
    status: statusMap[raw] || raw,
    amountNgwee: d.amount != null ? Math.round(Number(d.amount) * 100) : undefined,
    operatorTransactionId: d.transactionId || d.tid,
    tid: d.transactionId || d.tid,
    // Lipila claims instant per-transaction settlement, but amounts/signing
    // unpublished: do NOT infer settled until written confirmation.
    settlementStatus: undefined,
  };
}

/**
 * Webhook entry points. Both ack fast (202) and process async.
 * - Lenco: verify signature on exact bytes BEFORE any state change;
 *   bad signature = 401, no ack-as-success.
 * - Lipila: callback is a HINT ONLY until signing confirmed in writing;
 *   always re-query status by referenceId and apply the re-queried state.
 */
function makeWebhookHandlers(core, { lencoApiToken, lipilaClient, lencoKeyEncoding,
  lipilaRetries = 3, lipilaRetryDelayMs = 250, onLipilaError } = {}) {
  return {
    lenco(rawBody, headers) {
      const sig = headers['x-lenco-signature'] || headers['X-Lenco-Signature'];
      if (!verifyLencoSignature(rawBody, sig, lencoApiToken, lencoKeyEncoding)) {
        return { httpStatus: 401, ack: false, error: 'bad_signature' };
      }
      const ev = normalizeLenco(JSON.parse(rawBody.toString('utf8')));
      const eventKey = `lenco:${ev.operatorTransactionId || ev.reference}:${ev.status}:${ev.settlementStatus || ''}`;
      const result = core.applyCollectionEvent(eventKey, ev.reference, ev);
      return { httpStatus: 202, ack: true, ...result };
    },
    lipila(rawBody) {
      let hint = {};
      try { hint = JSON.parse(rawBody.toString('utf8')); } catch { /* hint may be junk */ }
      const referenceId = hint.referenceId || hint.reference;
      // Ack immediately; re-query in background. Callback data never confirms.
      const processing = (async () => {
        if (!referenceId || !lipilaClient) return { ok: false, error: 'missing_reference_or_client' };
        // Bounded retry of the re-query; never an unhandled rejection —
        // failure is surfaced/logged and the payment stays pending/retryable.
        let lastErr;
        for (let attempt = 1; attempt <= Math.max(1, lipilaRetries); attempt++) {
          try {
            const fresh = await lipilaClient.checkStatus(referenceId);
            const ev = normalizeLipila(fresh);
            const eventKey = `lipila:${referenceId}:${ev.status}:${ev.tid || ''}`;
            return core.applyCollectionEvent(eventKey, referenceId, ev);
          } catch (err) {
            lastErr = err;
            if (onLipilaError) onLipilaError(err, { referenceId, attempt });
            if (attempt < lipilaRetries && lipilaRetryDelayMs > 0) {
              await new Promise(r => setTimeout(r, lipilaRetryDelayMs * attempt));
            }
          }
        }
        return { ok: false, error: 'lipila_requery_failed',
                 attempts: Math.max(1, lipilaRetries),
                 cause: String(lastErr && lastErr.message || lastErr) };
      })();
      return { httpStatus: 202, ack: true, processing };
    },
  };
}

/** Thin Lipila client; base URL/key plug in when sandbox account exists. */
function makeLipilaClient({ baseUrl, apiKey, mode = 'test', fetchImpl = fetch }) {
  const v = validateAggregatorKey('lipila', apiKey, mode);
  if (!v.ok) throw new Error(v.error);
  return {
    async collectMobileMoney({ amount, phone, reference, callbackUrl }) {
      const r = await fetchImpl(`${baseUrl}/api/v1/collections/mobile-money`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-api-key': apiKey },
        body: JSON.stringify({ amount, phone, referenceId: reference, callbackUrl }),
      });
      return r.json();
    },
    async checkStatus(referenceId) {
      const r = await fetchImpl(
        `${baseUrl}/api/v1/collections/check-status?referenceId=${encodeURIComponent(referenceId)}`,
        { headers: { 'x-api-key': apiKey } });
      return r.json();
    },
  };
}

module.exports = {
  verifyLencoSignature, signLencoForTest, lencoWebhookHashKey,
  normalizeLenco, normalizeLipila, makeWebhookHandlers, makeLipilaClient,
};
