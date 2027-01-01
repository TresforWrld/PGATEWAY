'use strict';
// BYO-aggregator: merchants connect their OWN keys; money never passes
// through PGATEWAY. Validate key type against environment.
function validateAggregatorKey(provider, key, mode = 'test') {
  if (!key || typeof key !== 'string') return { ok: false, error: 'missing_key' };
  if (provider === 'lipila') {
    if (key.startsWith('lsk_')) {
      return mode === 'test' ? { ok: true, keyType: 'test' }
        : { ok: false, error: 'test_key_in_live_mode' };
    }
    if (key.startsWith('lpk_')) {
      return mode === 'live' ? { ok: true, keyType: 'live' }
        : { ok: false, error: 'live_key_refused_in_test_mode' };
    }
    return { ok: false, error: 'unrecognised_lipila_key_prefix' };
  }
  if (provider === 'lenco') {
    // Lenco key format to be confirmed in writing; only refuse obvious empties.
    return key.length >= 8 ? { ok: true, keyType: mode } : { ok: false, error: 'key_too_short' };
  }
  return { ok: false, error: 'unknown_provider' };
}
module.exports = { validateAggregatorKey };
