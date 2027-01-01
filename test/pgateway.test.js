'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const { ConfirmationCore } = require('../src/confirmation');
const { validateAggregatorKey } = require('../src/keys');
const { normalizePhone, networkHint } = require('../src/phones');
const { makeWebhookHandlers, makeLipilaClient, signLencoForTest, verifyLencoSignature } = require('../src/providers');
const { mockLipila, mockLenco, listen } = require('../src/mocks');

const mk = (core, ref, amt = 15000) =>
  core.createPayment({ reference: ref, amountNgwee: amt, provider: 'airtel', aggregator: 'lipila' }).payment;

test('screenshot never confirms', () => {
  const core = new ConfirmationCore(); const p = mk(core, 'r1');
  const r = core.submitProof(p.id, { type: 'screenshot', tid: 'ABC123' });
  assert.equal(r.confirmed, false); assert.equal(p.status, 'pending');
});

test('SMS amount+TID confirms; partial goes under_review', () => {
  const core = new ConfirmationCore();
  const a = mk(core, 'a'); core.matchSmsEvidence(a.id, { amountNgwee: 15000, tid: 'T1' });
  assert.equal(a.status, 'successful');
  const b = mk(core, 'b'); core.matchSmsEvidence(b.id, { amountNgwee: 15000 });
  assert.equal(b.status, 'under_review');
  const c = mk(core, 'c'); core.matchSmsEvidence(c.id, { amountNgwee: 9999, tid: 'T3' });
  assert.equal(c.status, 'under_review');
});

test('TID single-use: reuse rejected', () => {
  const core = new ConfirmationCore();
  const a = mk(core, 'a'); core.matchSmsEvidence(a.id, { amountNgwee: 15000, tid: 'DUP1' });
  const b = mk(core, 'b');
  const r = core.matchSmsEvidence(b.id, { amountNgwee: 15000, tid: 'dup1' });
  assert.equal(r.ok, false); assert.equal(r.error, 'tid_already_used');
  assert.notEqual(b.status, 'successful');
});

test('key validation: lpk_ refused in test, lsk_ refused in live', () => {
  assert.equal(validateAggregatorKey('lipila', 'lsk_abc', 'test').ok, true);
  assert.equal(validateAggregatorKey('lipila', 'lpk_abc', 'test').error, 'live_key_refused_in_test_mode');
  assert.equal(validateAggregatorKey('lipila', 'lsk_abc', 'live').ok, false);
  assert.equal(validateAggregatorKey('lipila', 'lpk_abc', 'live').ok, true);
  assert.throws(() => makeLipilaClient({ baseUrl: 'http://x', apiKey: 'lpk_live', mode: 'test' }),
    /live_key_refused_in_test_mode/);
});

test('phone hints Airtel/MTN/Zamtel, hint only', () => {
  assert.equal(networkHint('0977000001'), 'airtel');
  assert.equal(networkHint('+260966123456'), 'mtn');
  assert.equal(networkHint('0955123456'), 'zamtel');
  assert.equal(networkHint('0771234567'), 'airtel');
  assert.equal(networkHint('0991234567'), null);
  assert.equal(normalizePhone('+260977000001'), '0977000001');
});

test('Lenco signature over exact bytes; tamper fails', () => {
  const body = Buffer.from('{"event":"collection.successful","data":{"reference":"x"}}');
  const sig = signLencoForTest(body, 'tok');
  assert.equal(verifyLencoSignature(body, sig, 'tok'), true);
  assert.equal(verifyLencoSignature(Buffer.from(body.toString().replace('x', 'y')), sig, 'tok'), false);
  assert.equal(verifyLencoSignature(body, sig, 'wrong'), false);
});

test('Lenco webhook: pay_offline -> successful != settled; duplicate idempotent; bad sig 401', () => {
  const core = new ConfirmationCore(); const p = mk(core, 'len1');
  const h = makeWebhookHandlers(core, { lencoApiToken: 'tok' });
  const send = (data) => {
    const body = Buffer.from(JSON.stringify({ event: 'e', data }));
    return h.lenco(body, { 'x-lenco-signature': signLencoForTest(body, 'tok') });
  };
  let r = send({ reference: 'len1', status: 'pay-offline', amount: 150, operatorTransactionId: 'OP1' });
  assert.equal(r.httpStatus, 202); assert.equal(p.status, 'pay_offline');
  r = send({ reference: 'len1', status: 'successful', amount: 150, fee: 1.5, bearer: 'merchant',
             operatorTransactionId: 'OP1', settlementStatus: 'pending' });
  assert.equal(p.status, 'successful');
  assert.equal(p.settlementStatus, 'pending'); // successful is NOT settled
  assert.equal(p.feeNgwee, 150); assert.equal(p.feeBearer, 'merchant');
  const dup = send({ reference: 'len1', status: 'successful', amount: 150, fee: 1.5, bearer: 'merchant',
                     operatorTransactionId: 'OP1', settlementStatus: 'pending' });
  assert.equal(dup.duplicate, true);
  r = send({ reference: 'len1', status: 'successful', amount: 150,
             operatorTransactionId: 'OP1', settlementStatus: 'settled' });
  assert.equal(p.settlementStatus, 'settled');
  const bad = h.lenco(Buffer.from('{}'), { 'x-lenco-signature': 'deadbeef' });
  assert.equal(bad.httpStatus, 401);
  assert.equal(core.reconcile()[0].operatorTransactionId, 'OP1');
});

test('wrong amount from aggregator -> under_review, never auto-confirm', () => {
  const core = new ConfirmationCore(); const p = mk(core, 'amt1');
  core.applyCollectionEvent('e1', 'amt1', { status: 'successful', amountNgwee: 100 });
  assert.equal(p.status, 'under_review');
});

test('Lipila mock sandbox: 0001 success / 0002 failure / 0003 pending, hint-only callback', async (t) => {
  const lipila = mockLipila(); const base = await listen(lipila);
  t.after(() => lipila.close());
  const core = new ConfirmationCore();
  const client = makeLipilaClient({ baseUrl: base, apiKey: 'lsk_test', mode: 'test' });
  const h = makeWebhookHandlers(core, { lipilaClient: client });

  for (const [ref, phone, expect] of [
    ['lip-ok', '0977000001', 'successful'],
    ['lip-fail', '0977000002', 'failed'],
    ['lip-pend', '0977000003', 'pending'],
  ]) {
    const p = mk(core, ref);
    await client.collectMobileMoney({ amount: 150, phone, reference: ref });
    // Forged callback claiming success must NOT confirm by itself:
    const forged = h.lipila(Buffer.from(JSON.stringify({ referenceId: ref, status: 'successful' })));
    assert.equal(forged.httpStatus, 202); // ack fast
    assert.equal(p.status, 'pending');    // not confirmed before re-query
    await forged.processing;              // re-query decides
    assert.equal(p.status, expect, ref);
    if (expect === 'successful') assert.equal(p.settlementStatus, 'pending'); // not inferred
  }
});

test('mock Lenco end-to-end webhook across networks', async (t) => {
  const lenco = mockLenco({ apiToken: 'tok' }); const base = await listen(lenco);
  t.after(() => lenco.close());
  const core = new ConfirmationCore();
  const h = makeWebhookHandlers(core, { lencoApiToken: 'tok' });
  const receiver = http.createServer((req, res) => {
    const c = []; req.on('data', d => c.push(d));
    req.on('end', () => { const r = h.lenco(Buffer.concat(c), req.headers); res.writeHead(r.httpStatus); res.end(); });
  });
  const cb = await listen(receiver); t.after(() => receiver.close());

  for (const [ref, phone] of [['airtel1', '0977000001'], ['mtn1', '0966123456'], ['zamtel1', '0955123456']]) {
    const p = mk(core, ref);
    const r = await fetch(`${base}/collections/mobile-money`, {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ amount: 150, phone, reference: ref, callbackUrl: cb }),
    }).then(x => x.json());
    assert.equal(r.status, 'pay-offline'); // authorize-on-handset state first
    await new Promise(s => setTimeout(s, 60));
    assert.equal(p.status, 'successful', ref);
    assert.equal(p.settlementStatus, 'pending');
    assert.equal(p.operatorTransactionId, 'LEN-' + ref);
  }
});

// --- PR #3 joint-review fixes (raptor6k) ---
test('review fix 1: successful with missing amount -> under_review', () => {
  const core = new ConfirmationCore(); const p = mk(core, 'miss1');
  const r = core.applyCollectionEvent('m1', 'miss1', { status: 'successful' });
  assert.equal(r.ok, true); assert.equal(p.status, 'under_review');
  assert.equal(p.confirmedAt, null);
});

test('review fix 2: errored event retry not swallowed as duplicate', () => {
  const core = new ConfirmationCore(); const p = mk(core, 'retry1');
  let r = core.applyCollectionEvent('ev1', 'retry1', { status: 'bogus_status' });
  assert.equal(r.ok, false); assert.equal(r.error, 'unknown_collection_status');
  r = core.applyCollectionEvent('ev1', 'retry1', { status: 'successful', amountNgwee: p.amountNgwee });
  assert.equal(r.ok, true); assert.equal(r.duplicate, false);
  assert.equal(p.status, 'successful');
  const dup = core.applyCollectionEvent('ev1', 'retry1', { status: 'successful', amountNgwee: p.amountNgwee });
  assert.equal(dup.duplicate, true);
});

test('review fix 3: Lipila re-query failure handled, bounded retry, no rejection', async () => {
  const core = new ConfirmationCore(); const p = mk(core, 'lip-retry');
  let calls = 0; const errors = [];
  const flaky = { async checkStatus() {
    calls++;
    if (calls < 3) throw new Error('network_down');
    return { referenceId: 'lip-retry', status: 'successful', amount: 150, transactionId: 'LIP1' };
  } };
  const h = makeWebhookHandlers(core, { lipilaClient: flaky, lipilaRetries: 3,
    lipilaRetryDelayMs: 1, onLipilaError: (e, ctx) => errors.push(ctx.attempt) });
  const r = await h.lipila(Buffer.from(JSON.stringify({ referenceId: 'lip-retry' }))).processing;
  assert.equal(r.ok, true); assert.equal(calls, 3); assert.deepEqual(errors, [1, 2]);
  assert.equal(p.status, 'successful');

  const core2 = new ConfirmationCore(); const p2 = mk(core2, 'lip-dead');
  const dead = { async checkStatus() { throw new Error('still_down'); } };
  const h2 = makeWebhookHandlers(core2, { lipilaClient: dead, lipilaRetries: 2, lipilaRetryDelayMs: 1 });
  const r2 = await h2.lipila(Buffer.from(JSON.stringify({ referenceId: 'lip-dead' }))).processing;
  assert.equal(r2.ok, false); assert.equal(r2.error, 'lipila_requery_failed');
  assert.equal(r2.attempts, 2); assert.equal(p2.status, 'pending'); // retryable, not confirmed
});

test('review fix 4: duplicate reference rejected 409, first payment kept', () => {
  const core = new ConfirmationCore();
  const a = core.createPayment({ id: 'a1', reference: 'ref-x', amountNgwee: 10000 });
  const b = core.createPayment({ id: 'b2', reference: 'ref-x', amountNgwee: 20000 });
  assert.equal(b.duplicate, true); assert.equal(b.error, 'duplicate_reference');
  assert.equal(b.httpStatus, 409); assert.equal(b.payment.id, 'a1');
  assert.equal(core.get('ref-x').id, 'a1');
  assert.equal(core.payments.size, 1);
});
