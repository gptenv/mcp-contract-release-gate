import { Hono } from 'hono';
import { paymentMiddleware, x402ResourceServer } from '@x402/hono';
import { HTTPFacilitatorClient } from '@x402/core/server';
import { ExactEvmScheme } from '@x402/evm/exact/server';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/server';
import { compareMcpContracts, previewMcpContractComparison, CONTRACT_LIMITS } from './contract.mjs';
import { probeAndCompareMcpServer } from './probe.mjs';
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

app.get('/health', c => c.json({ ok: true, service: 'mcp-contract-release-gate', version: '0.1.0' }));
app.all('/mcp', async c => {
  const server = createMcpServer();
  const transport = new WebStandardStreamableHTTPServerTransport({ sessionIdGenerator: undefined, enableJsonResponse: true });
  await server.connect(transport);
  return transport.handleRequest(c.req.raw);
});
app.get('/', c => c.html(`<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><title>MCP Contract Release Gate</title><style>body{font:16px/1.55 system-ui;max-width:880px;margin:3rem auto;padding:0 1.2rem;color:#17212b}h1{line-height:1.1}code,pre{background:#f1f4f7;padding:.2rem .4rem;border-radius:4px}li{margin:.45rem 0}</style><h1>MCP Contract Release Gate</h1><p>Catch breaking changes in MCP tool, resource and prompt contracts before you ship. Compare saved snapshots or probe a public HTTPS MCP endpoint and get a compatibility result, findings and a targeted release test plan.</p><h2>Try it</h2><p>Free preview: <code>POST /v1/release-gate-preview</code>, up to ${CONTRACT_LIMITS.freeMaxTools} tools per snapshot. Remote probe preview: <code>POST /v1/probe-release-gate-preview</code>, up to ${CONTRACT_LIMITS.freeMaxTools} tools.</p><p>Full report and public endpoint probe: <code>POST /v1/release-gate</code> or <code>POST /v1/probe-release-gate</code>, $0.10 USDC on Base via x402.</p><h2>Design boundaries</h2><ul><li>Only public HTTPS MCP endpoints on the default port are probed. Redirects are rejected.</li><li>No tool is executed. The probe requests server discovery and lists tools, resources and prompts only.</li><li>Reports are computed in memory; request bodies and snapshots are not stored.</li><li>Schema compatibility is conservative: composed schemas and output changes are flagged for human review.</li></ul><p>Open <a href="/openapi.json">OpenAPI description</a> or <a href="/payments">payment options</a>.</p>`));
app.get('/payments', c => c.html(`<h1>Payment options</h1><p>x402 USDC on Base is supported automatically at paid API routes.</p><p>EVM address: <code>0x8CDcbCAC0453b1e94aFf0DDB552d409fea6b7F9F</code></p><p>Bitcoin: <code>bc1q7x4n86m5u8lkekzlqjwqnx2fdjdzm0elgwuud5</code></p><p>Interac e-Transfer or PayPal: <code>jeremy@jeremycarter.ca</code></p><p>Manual payments are not automatically matched to API access. Contact the recipient with a transaction reference to arrange access.</p>`));
app.get('/openapi.json', c => c.json({ openapi: '3.1.0', info: { title: 'MCP Contract Release Gate', version: '0.1.0' }, servers: [{ url: new URL(c.req.url).origin }], paths: {
  '/v1/release-gate-preview': { post: { summary: 'Free comparison preview, limited to 10 tools', responses: { '200': { description: 'Release comparison' } } } },
  '/v1/probe-release-gate-preview': { post: { summary: 'Probe and compare a public HTTPS MCP server, limited to 10 tools', responses: { '200': { description: 'Probe and comparison' } } } },
  '/v1/release-gate': { post: { summary: 'Full comparison, $0.10 USDC on Base via x402', responses: { '200': { description: 'Release comparison' }, '402': { description: 'Payment required' } } } },
  '/v1/probe-release-gate': { post: { summary: 'Full public MCP probe and comparison, $0.10 USDC on Base via x402', responses: { '200': { description: 'Probe and comparison' }, '402': { description: 'Payment required' } } } },
} }));

app.post('/v1/release-gate-preview', async c => {
  try { return c.json(previewMcpContractComparison(await body(c))); } catch (error) { return err(c, error); }
});
app.post('/v1/probe-release-gate-preview', async c => {
  try {
    const input = await body(c);
    const { candidate, comparison } = await probeAndCompareMcpServer(input);
    if (candidate.tools.length > CONTRACT_LIMITS.freeMaxTools) return c.json({ error: `Free probe is limited to ${CONTRACT_LIMITS.freeMaxTools} tools.` }, 413);
    if (!input.baseline) return c.json({ candidate, comparison });
    return c.json({ candidate, comparison: previewMcpContractComparison({ baseline: input.baseline, candidate }) });
  } catch (error) { return err(c, error); }
});

app.post('/v1/release-gate', async (c, next) => {
  if (c.req.header('payment-signature')) {
    try { c.set('report', compareMcpContracts({ ...(await body(c)), includeSnapshots: true })); }
    catch (error) { return err(c, error); }
  }
  return paid(c, next);
}, c => c.json(c.get('report')));

app.post('/v1/probe-release-gate', async (c, next) => {
  if (c.req.header('payment-signature')) {
    try { c.set('report', await probeAndCompareMcpServer(await body(c))); }
    catch (error) { return err(c, error); }
  }
  return paid(c, next);
}, c => c.json(c.get('report')));

export default app;
