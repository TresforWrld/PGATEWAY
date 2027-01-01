'use strict';
const crypto = require('node:crypto');

/**
 * Provider-agnostic confirmation core (settled joint rules, 2026-12-31):
 * - Screenshot alone NEVER confirms; it only creates/attaches to pending.
 * - SMS/manual fallback: amount AND TID must both match to confirm;
 *   amount-only or TID-only -> under_review.
 * - Each TID confirms exactly one payment; reuse rejected as duplicate.
 * - Aggregator collection.successful != settled: settlement tracked
 *   separately, never inferred from success.
 * Amounts are ngwee integers.
 */
class ConfirmationCore {
  constructor() {
    this.payments = new Map();      // id -> payment
    this.byReference = new Map();   // merchant reference -> id
    this.usedTids = new Map();      // tid -> payment id
    this.seenEvents = new Set();    // idempotency keys for webhooks
  }

  createPayment({ id, reference, amountNgwee, provider, aggregator, customerPhone }) {
    if (!Number.isInteger(amountNgwee) || amountNgwee <= 0) throw new Error('amount_ngwee_must_be_positive_integer');
    const pid = id || 'pay_' + crypto.randomUUID();
    if (this.payments.has(pid)) return { payment: this.payments.get(pid), duplicate: true };
    if (reference && this.byReference.has(reference)) {
      // Reference collision with a different id: reject, never overwrite/orphan.
      return { payment: this.payments.get(this.byReference.get(reference)),
               duplicate: true, error: 'duplicate_reference', httpStatus: 409 };
    }
    const payment = {
      id: pid, reference, amountNgwee, provider, aggregator, customerPhone,
      status: 'pending',            // pending|pay_offline|successful|failed|under_review
      settlementStatus: 'pending',  // pending|settled — separate from status
      tid: null, operatorTransactionId: null, feeNgwee: null, feeBearer: null,
      failureReason: null, proof: [], createdAt: new Date().toISOString(),
      confirmedAt: null, settledAt: null,
    };
    this.payments.set(pid, payment);
    if (reference) this.byReference.set(reference, pid);
    return { payment, duplicate: false };
  }

  get(idOrReference) {
    return this.payments.get(idOrReference) ||
      this.payments.get(this.byReference.get(idOrReference)) || null;
  }

  /** Screenshot/proof submission: attaches proof, NEVER confirms. */
  submitProof(idOrReference, proof) {
    const p = this.get(idOrReference);
    if (!p) return { ok: false, error: 'payment_not_found' };
    p.proof.push({ ...proof, at: new Date().toISOString() });
    return { ok: true, payment: p, confirmed: p.status === 'successful' };
  }

  /**
   * SMS/manual fallback match. evidence: {amountNgwee, tid}
   * Both match -> confirm. Exactly one matches -> under_review.
   * TID already used by another payment -> duplicate rejected.
   */
  matchSmsEvidence(idOrReference, { amountNgwee, tid }) {
    const p = this.get(idOrReference);
    if (!p) return { ok: false, error: 'payment_not_found' };
    if (p.status === 'successful') return { ok: true, payment: p, duplicate: true };
    const normTid = tid ? String(tid).trim().toUpperCase() : null;
    if (normTid && this.usedTids.has(normTid) && this.usedTids.get(normTid) !== p.id) {
      return { ok: false, error: 'tid_already_used', payment: p };
    }
    const amountMatch = amountNgwee === p.amountNgwee;
    const tidMatch = !!normTid && (!p.tid || p.tid === normTid);
    if (amountMatch && normTid && tidMatch) {
      p.tid = normTid;
      this.usedTids.set(normTid, p.id);
      return { ok: true, payment: this._confirm(p, 'sms') };
    }
    if (amountMatch !== !!normTid) { // exactly one side present/matching
      p.status = 'under_review';
      return { ok: true, payment: p, review: true };
    }
    p.status = 'under_review';
    return { ok: true, payment: p, review: true };
  }

  _confirm(p, source) {
    p.status = 'successful';
    p.confirmedAt = p.confirmedAt || new Date().toISOString();
    p.confirmationSource = source;
    return p;
  }

  /**
   * Apply a VERIFIED aggregator collection state (already signature-checked
   * or re-queried — never raw unverified callback data for Lipila).
   * Idempotent: same eventKey twice = duplicate ack, no state change.
   */
  applyCollectionEvent(eventKey, idOrReference, ev) {
    if (this.seenEvents.has(eventKey)) {
      return { ok: true, duplicate: true, payment: this.get(idOrReference) };
    }
    const p = this.get(idOrReference);
    if (!p) return { ok: false, error: 'payment_not_found' };
    // Mark seen only after successful application (below), so a retry of
    // an event that errored is not swallowed as a duplicate.

    if (ev.operatorTransactionId) p.operatorTransactionId = ev.operatorTransactionId;
    if (Number.isInteger(ev.feeNgwee)) p.feeNgwee = ev.feeNgwee;
    if (ev.feeBearer) p.feeBearer = ev.feeBearer; // 'merchant' | 'customer'
    if (ev.reasonForFailure) p.failureReason = ev.reasonForFailure;

    if (ev.tid) {
      const normTid = String(ev.tid).trim().toUpperCase();
      if (this.usedTids.has(normTid) && this.usedTids.get(normTid) !== p.id) {
        p.status = 'under_review';
        return { ok: false, error: 'tid_already_used', payment: p };
      }
      p.tid = normTid; this.usedTids.set(normTid, p.id);
    }

    switch (ev.status) {
      case 'pay_offline': // customer still authorizing on handset
        if (p.status === 'pending') p.status = 'pay_offline';
        break;
      case 'successful':
        // Amount must match expectation, else review — never auto-confirm wrong amount.
        if (!Number.isInteger(ev.amountNgwee) || ev.amountNgwee !== p.amountNgwee) {
          // Missing amount is unverified: review, never auto-confirm.
          p.status = 'under_review';
        } else {
          this._confirm(p, p.aggregator || 'aggregator');
        }
        break;
      case 'failed':
        if (p.status !== 'successful') p.status = 'failed';
        break;
      case 'pending':
        break;
      default:
        return { ok: false, error: 'unknown_collection_status', payment: p };
    }
    // Settlement is its own axis: only an explicit settled signal settles.
    if (ev.settlementStatus === 'settled' && p.settlementStatus !== 'settled') {
      p.settlementStatus = 'settled';
      p.settledAt = new Date().toISOString();
    }
    this.seenEvents.add(eventKey);
    return { ok: true, duplicate: false, payment: p };
  }

  /** Reconciliation view keyed by operator transaction id. */
  reconcile() {
    return [...this.payments.values()]
      .filter(p => p.operatorTransactionId)
      .map(p => ({
        operatorTransactionId: p.operatorTransactionId, paymentId: p.id,
        reference: p.reference, amountNgwee: p.amountNgwee,
        feeNgwee: p.feeNgwee, feeBearer: p.feeBearer,
        status: p.status, settlementStatus: p.settlementStatus,
      }));
  }
}

module.exports = { ConfirmationCore };
