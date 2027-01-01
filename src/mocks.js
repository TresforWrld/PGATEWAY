'use strict';
const http = require('node:http');
const { signLencoForTest } = require('./providers');

/**
 * Mock sandbox servers so the harness runs before real Lipila/Lenco
 * sandbox keys exist. Behaviour mirrors documented test semantics:
 * Lipila test numbers 0977000001 success / ...002 failure / ...003 pending.
 * Lenco: collection starts pay-offline, then successful (settlement pending),
 * fee + bearer + operatorTransactionId present.
 */
function readBody(req) {
  return new Promise(res => { const c = []; req.on('data', d => c.push(d)); req.on('end', () => res(Buffer.concat(c))); });
}
function json(res, code, obj) {
  res.writeHead(code, { 'content-type': 'application/json' });
  res.end(JSON.stringify(obj));
}

function mockLipila() {
  const collections = new Map();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (!String(req.headers['x-api-key'] || '').startsWith('lsk_')) {
      return json(res, 401, { error: 'sandbox key (lsk_) required' });
    }
    if (req.method === 'POST' && url.pathname === '/api/v1/collections/mobile-money') {
      const body = JSON.parse((await readBody(req)).toString() || '{}');
      const phone = String(body.phone || '');
      const status = phone.endsWith('0001') ? 'successful'
        : phone.endsWith('0002') ? 'failed' : 'pending'; // ...0003 and others
      const record = {
        referenceId: body.referenceId, status, amount: body.amount,
        transactionId: status === 'successful' ? 'LIP-' + body.referenceId : undefined,
      };
      collections.set(body.referenceId, record);
      // Fire hint callback (unsigned, like documented SDK example).
      if (body.callbackUrl) {
        fetch(body.callbackUrl, {
          method: 'POST', headers: { 'content-type': 'application/json' },
          body: JSON.stringify({ referenceId: body.referenceId, status }),
        }).catch(() => {});
      }
      return json(res, 200, record);
    }
    if (req.method === 'GET' && url.pathname === '/api/v1/collections/check-status') {
      const rec = collections.get(url.searchParams.get('referenceId'));
      return rec ? json(res, 200, rec) : json(res, 404, { error: 'not_found' });
    }
    return json(res, 404, { error: 'not_found' });
  });
  return server;
}

function mockLenco({ apiToken = 'test-token', feeBearer = 'merchant' } = {}) {
  const collections = new Map();
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    if (req.method === 'POST' && url.pathname === '/collections/mobile-money') {
      const body = JSON.parse((await readBody(req)).toString() || '{}');
      const amount = Number(body.amount);
      const record = {
        reference: body.reference, status: 'pay-offline',
        amount, fee: Math.round(amount * 0.01 * 100) / 100, bearer: feeBearer,
        operatorTransactionId: 'LEN-' + body.reference,
        settlementStatus: 'pending',
      };
      collections.set(body.reference, record);
      // Customer authorizes on handset -> successful, still NOT settled.
      setTimeout(() => {
        record.status = String(body.phone || '').endsWith('0002') ? 'failed' : 'successful';
        if (record.status === 'failed') record.reasonForFailure = 'customer_declined';
        if (body.callbackUrl) {
          const payload = Buffer.from(JSON.stringify({ event: 'collection.' + record.status, data: record }));
          fetch(body.callbackUrl, {
            method: 'POST',
            headers: { 'content-type': 'application/json', 'x-lenco-signature': signLencoForTest(payload, apiToken) },
            body: payload,
          }).catch(() => {});
        }
      }, 10);
      return json(res, 200, record);
    }
    if (req.method === 'GET' && url.pathname.startsWith('/collections/')) {
      const rec = collections.get(decodeURIComponent(url.pathname.split('/')[2]));
      return rec ? json(res, 200, rec) : json(res, 404, { error: 'not_found' });
    }
    return json(res, 404, { error: 'not_found' });
  });
  return server;
}

function listen(server) {
  return new Promise(res => server.listen(0, '127.0.0.1', () =>
    res(`http://127.0.0.1:${server.address().port}`)));
}

module.exports = { mockLipila, mockLenco, listen };
