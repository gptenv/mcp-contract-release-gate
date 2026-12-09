import { Hono } from 'hono';
import { paymentMiddleware, x402ResourceServer } from '@x402/hono';
import { HTTPFacilitatorClient } from '@x402/core/server';
import { ExactEvmScheme } from '@x402/evm/exact/server';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import { compareMcpContracts, previewMcpContractComparison, stableJson, CONTRACT_LIMITS } from './contract.mjs';
import { probeAndCompareMcpServer, probeMcpServer } from './probe.mjs';
import { createMcpServer } from './mcp-server.mjs';

const app = new Hono();
const scheme = new ExactEvmScheme();
const paymentServer = new x402ResourceServer(new HTTPFacilitatorClient({ url: 'https://facilitator.payai.network' })).register('eip155:8453', scheme);
const routes = (payTo) => ({
  'POST /v1/release-gate': { accepts: [{ scheme: 'exact', price: '$0.10', network: 'eip155:8453', payTo }], description: 'Compare full MCP contracts and return a release gate report', mimeType: 'application/json' },
  'POST /v1/probe-release-gate': { accepts: [{ scheme: 'exact', price: '$0.10', network: 'eip155:8453', payTo }], description: 'Probe and compare a public MCP server contract', mimeType: 'application/json' },
});

async function paid(c, next) {
  if (!c.env.PAY_TO) return c.json({ error: 'Payment receiver is not configured.' }, 503);
  const response = await paymentMiddleware(routes(c.env.PAY_TO), paymentServer)(c, next);
  if (response?.status === 402 && response.headers.has('payment-required')) {
    const headers = new Headers(response.headers);
    headers.set('Content-Type', 'application/json; charset=utf-8');
    return new Response(atob(headers.get('payment-required')), { status: 402, headers });
  }
  return response;
}

function body(c) { return c.req.json(); }
function err(c, error) { return c.json({ error: String(error?.message ?? error).slice(0, 500) }, 400); }
async function inputHash(value) {
  const bytes = new TextEncoder().encode(stableJson(value));
  const digest = new Uint8Array(await crypto.subtle.digest('SHA-256', bytes));
  return Array.from(digest, byte => byte.toString(16).padStart(2, '0')).join('');
}
async function stripeRequest(env, path, init = {}) {
  const response = await fetch(`https://api.stripe.com/v1/checkout/sessions${path}`, {
    ...init,
    headers: { authorization: `Bearer ${env.STRIPE_SECRET_KEY}`, ...(init.headers ?? {}) },
  });
  return response;
}

app.get('/health', c => c.json({ ok: true, service: 'mcp-contract-release-gate', version: '0.1.2', stripeConfigured: Boolean(c.env.STRIPE_SECRET_KEY) }));
app.all('/mcp', async c => {
  const server = createMcpServer();
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(c.req.raw);
});
app.get('/', c => c.html(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>MCP Contract Release Gate</title><style>body{font:16px/1.55 system-ui;max-width:880px;margin:3rem auto;padding:0 1.2rem;color:#17212b}h1{line-height:1.1}code,pre{background:#f1f4f7;padding:.2rem .4rem;border-radius:4px}li{margin:.45rem 0}</style><h1>MCP Contract Release Gate</h1><p>Catch breaking changes in MCP tool, resource and prompt contracts before you ship. Compare saved snapshots or probe a public HTTPS MCP endpoint and get a compatibility result, findings and a targeted release test plan.</p><h2>Try it</h2><p>Free preview: <code>POST /v1/release-gate-preview</code>, up to ${CONTRACT_LIMITS.freeMaxTools} tools per snapshot. Remote probe preview: <code>POST /v1/probe-release-gate-preview</code>, up to ${CONTRACT_LIMITS.freeMaxTools} tools.</p><p>Full report and public endpoint probe: <code>POST /v1/release-gate</code> or <code>POST /v1/probe-release-gate</code>, $0.10 USDC on Base via x402.</p><h2>Design boundaries</h2><ul><li>Only public HTTPS MCP endpoints on the default port are probed. Redirects are rejected.</li><li>No tool is executed. The probe requests server discovery and lists tools, resources and prompts only.</li><li>Reports are computed in memory; request bodies and snapshots are not stored.</li><li>Schema compatibility is conservative: composed schemas and output changes are flagged for human review.</li></ul><p>Open <a href="/openapi.json">OpenAPI description</a> or <a href="/payments">payment options</a>.</p>`));
app.get('/payments', c => c.html(`<h1>Payment options</h1><p>x402 USDC on Base is supported automatically at paid API routes.</p><p>${c.env.STRIPE_SECRET_KEY ? 'Stripe Checkout is available at POST /v1/stripe-checkout (USD 1.00 per report).' : 'Stripe Checkout is not configured yet; x402 USDC on Base is available.'}</p><p>EVM address: <code>0x8CDcbCAC0453b1e94aFf0DDB552d409fea6b7F9F</code></p><p>Bitcoin: <code>bc1q7x4n86m5u8lkekzlqjwqnx2fdjdzm0elgwuud5</code></p><p>Interac e-Transfer or PayPal: <code>jeremy@jeremycarter.ca</code></p><p>Manual payments are not automatically matched to API access. Contact the recipient with a transaction reference to arrange access.</p>`));
app.get('/openapi.json', c => c.json({ openapi: '3.1.0', info: { title: 'MCP Contract Release Gate', version: '0.1.2' }, servers: [{ url: new URL(c.req.url).origin }], paths: {
  '/v1/release-gate-preview': { post: { summary: 'Free comparison preview, limited to 10 tools', responses: { '200': { description: 'Release comparison' } } } },
  '/v1/probe-release-gate-preview': { post: { summary: 'Probe and compare a public HTTPS MCP server, limited to 10 tools', responses: { '200': { description: 'Probe and comparison' } } } },
  '/v1/release-gate': { post: { summary: 'Full comparison, $0.10 USDC on Base via x402', responses: { '200': { description: 'Release comparison' }, '402': { description: 'Payment required' } } } },
  '/v1/probe-release-gate': { post: { summary: 'Full public MCP probe and comparison, $0.10 USDC on Base via x402', responses: { '200': { description: 'Probe and comparison' }, '402': { description: 'Payment required' } } } },
  '/v1/stripe-checkout': { post: { summary: 'Create a $1.00 USD Stripe Checkout Session when STRIPE_SECRET_KEY is configured', responses: { '200': { description: 'Checkout URL' }, '503': { description: 'Stripe is not configured' } } } },
  '/v1/stripe-report': { post: { summary: 'Verify a paid Stripe Checkout Session and return its matching report', responses: { '200': { description: 'Verified report' }, '402': { description: 'Payment not verified' } } } },
} }));

app.post('/v1/release-gate-preview', async c => {
  try { return c.json(previewMcpContractComparison(await body(c))); } catch (error) { return err(c, error); }
});
app.post('/v1/stripe-checkout', async c => {
  if (!c.env.STRIPE_SECRET_KEY) return c.json({ error: 'Stripe Checkout is not configured. Add the SaladFinder Stripe secret as STRIPE_SECRET_KEY.' }, 503);
  try {
    const { kind, input } = await body(c);
    if (!['compare', 'probe'].includes(kind) || !input || typeof input !== 'object' || Array.isArray(input)) return c.json({ error: 'Provide kind as compare or probe and an input object.' }, 400);
    if (kind === 'compare') compareMcpContracts(input);
    if (kind === 'probe' && typeof input.url !== 'string') return c.json({ error: 'Probe checkout requires input.url.' }, 400);
    const hash = await inputHash({ kind, input });
    const origin = new URL(c.req.url).origin;
    const params = new URLSearchParams({
      mode: 'payment',
      success_url: `${origin}/?checkout=complete&session_id={CHECKOUT_SESSION_ID}`,
      cancel_url: `${origin}/?checkout=cancelled`,
      'line_items[0][price_data][currency]': 'usd',
      'line_items[0][price_data][unit_amount]': '100',
      'line_items[0][price_data][product_data][name]': 'MCP Contract Release Gate report',
      'line_items[0][quantity]': '1',
      'metadata[kind]': kind,
      'metadata[input_hash]': hash,
    });
    const response = await stripeRequest(c.env, '', { method: 'POST', body: params, headers: { 'content-type': 'application/x-www-form-urlencoded' } });
    const session = await response.json();
    if (!response.ok || typeof session.url !== 'string' || !session.url.startsWith('https://checkout.stripe.com/')) return c.json({ error: 'Stripe could not create a Checkout Session.' }, 502);
    return c.json({ checkoutUrl: session.url, sessionId: session.id, amount: 'USD 1.00', expiresAt: session.expires_at });
  } catch (error) { return err(c, error); }
});
app.post('/v1/stripe-report', async c => {
  if (!c.env.STRIPE_SECRET_KEY) return c.json({ error: 'Stripe Checkout is not configured. Add the SaladFinder Stripe secret as STRIPE_SECRET_KEY.' }, 503);
  try {
    const { sessionId, kind, input } = await body(c);
    if (typeof sessionId !== 'string' || !/^cs_(test_|live_)?[A-Za-z0-9]+$/.test(sessionId) || !['compare', 'probe'].includes(kind) || !input || typeof input !== 'object' || Array.isArray(input)) return c.json({ error: 'Provide a Checkout Session ID, kind, and input.' }, 400);
    const response = await stripeRequest(c.env, `/${encodeURIComponent(sessionId)}`);
    const session = await response.json();
    if (!response.ok) return c.json({ error: 'Stripe could not verify that Checkout Session.' }, 402);
    const hash = await inputHash({ kind, input });
    if (session.mode !== 'payment' || session.status !== 'complete' || session.payment_status !== 'paid' || session.amount_total !== 100 || session.currency !== 'usd' || session.metadata?.kind !== kind || session.metadata?.input_hash !== hash) return c.json({ error: 'Payment is incomplete or the Session does not match these report inputs.' }, 402);
    if (kind === 'compare') return c.json(compareMcpContracts({ ...input, includeSnapshots: true }));
    return c.json(await probeAndCompareMcpServer(input));
  } catch (error) { return err(c, error); }
});
app.post('/v1/probe-release-gate-preview', async c => {
  try {
    const input = await body(c);
    const candidate = await probeMcpServer(input.url, { maxTools: CONTRACT_LIMITS.freeMaxTools });
    return c.json({ candidate, comparison: input.baseline ? previewMcpContractComparison({ baseline: input.baseline, candidate }) : null });
  } catch (error) { return err(c, error); }
});

app.post('/v1/release-gate', (c, next) => paid(c, next), async c => {
  try { return c.json(compareMcpContracts({ ...(await body(c)), includeSnapshots: true })); }
  catch (error) { return err(c, error); }
});

app.post('/v1/probe-release-gate', (c, next) => paid(c, next), async c => {
  try { return c.json(await probeAndCompareMcpServer(await body(c))); }
  catch (error) { return err(c, error); }
});

export default app;
