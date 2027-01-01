'use strict';
// Prefix is a hint only — never hard-reject, never auto-assign provider.
const HINTS = [
  [/^0(97|77|57)/, 'airtel'],
  [/^0(96|76)/, 'mtn'],
  [/^0(95|75)/, 'zamtel'],
];
function normalizePhone(input) {
  const d = String(input || '').replace(/[\s-]/g, '');
  if (/^\+260\d{9}$/.test(d)) return '0' + d.slice(4);
  if (/^260\d{9}$/.test(d)) return '0' + d.slice(3);
  if (/^0\d{9}$/.test(d)) return d;
  return null;
}
function networkHint(phone) {
  const p = normalizePhone(phone);
  if (!p) return null;
  for (const [re, net] of HINTS) if (re.test(p)) return net;
  return null;
}
module.exports = { normalizePhone, networkHint };
