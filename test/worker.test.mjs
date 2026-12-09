import test from 'node:test';
import assert from 'node:assert/strict';
import worker from '../worker.mjs';
import { stableJson } from '../contract.mjs';

const env = { PAY_TO: '0x8CDcbCAC0453b1e94aFf0DDB552d409fea6b7F9F' };

test('health and OpenAPI routes are available', async () => {
  const health = await worker.request('/health', {}, env);
  assert.equal(health.status, 200);
  assert.equal((await health.json()).ok, true);
  assert.equal((await worker.request('/openapi.json', {}, env)).status, 200);
});

test('free release preview returns a breaking classification', async () => {
  const response = await worker.request('/v1/release-gate-preview', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ baseline: { tools: [{ name: 'go', inputSchema: { type: 'object' } }] }, candidate: { tools: [] } }),
  }, env);
  assert.equal(response.status, 200);
  assert.equal((await response.json()).status, 'breaking');
});

test('MCP endpoint returns preview tools', async () => {
  const response = await worker.request('/mcp', {
    method: 'POST', headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', 'mcp-protocol-version': '2025-11-25', origin: 'https://client.example' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  }, env);
  const payload = await response.json();
  assert.equal(response.status, 200);
  assert.ok(payload.result.tools.some(tool => tool.name === 'compare_mcp_contracts_preview'));
});

test('paid REST route returns a payment challenge before parsing the report body', async () => {
  const response = await worker.request('/v1/release-gate', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{not-json',
  }, env);
  assert.equal(response.status, 402);
  assert.ok(response.headers.has('payment-required'));
});

test('Stripe checkout stays disabled without an account secret', async () => {
  const response = await worker.request('/v1/stripe-checkout', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'compare', input: {} }),
  }, env);
  assert.equal(response.status, 503);
});

test('Stripe checkout creates a fixed price session and paid report verifies its inputs', async () => {
  const originalFetch = globalThis.fetch;
  const calls = [];
  const input = { baseline: { tools: [] }, candidate: { tools: [] } };
  const hashBytes = new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(stableJson({ kind: 'compare', input }))));
  const inputHash = Array.from(hashBytes, byte => byte.toString(16).padStart(2, '0')).join('');
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url, init });
    if (init.method === 'POST') return Response.json({ id: 'cs_test_abc123', url: 'https://checkout.stripe.com/c/pay/cs_test_abc123', expires_at: 123 });
    return Response.json({ id: 'cs_test_abc123', mode: 'payment', status: 'complete', payment_status: 'paid', amount_total: 100, currency: 'usd', metadata: { kind: 'compare', input_hash: inputHash } });
  };
  try {
    const secretEnv = { ...env, STRIPE_SECRET_KEY: 'sk_test_fixture' };
    const checkout = await worker.request('/v1/stripe-checkout', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ kind: 'compare', input }),
    }, secretEnv);
    assert.equal(checkout.status, 200);
    assert.match((await checkout.json()).checkoutUrl, /^https:\/\/checkout\.stripe\.com\//);
    const fields = new URLSearchParams(calls[0].init.body);
    assert.equal(fields.get('line_items[0][price_data][unit_amount]'), '100');
    assert.equal(fields.get('mode'), 'payment');
    const report = await worker.request('/v1/stripe-report', {
      method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sessionId: 'cs_test_abc123', kind: 'compare', input }),
    }, secretEnv);
    assert.equal(report.status, 200);
    assert.equal((await report.json()).status, 'compatible');
  } finally { globalThis.fetch = originalFetch; }
});
