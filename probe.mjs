import { compareMcpContracts } from './contract.mjs';

const CURRENT_PROTOCOL = '2026-07-28';
const LEGACY_PROTOCOL = '2025-11-25';
const MAX_RESPONSE_CHARS = 1_500_000;
const MAX_PAGES = 10;
const timeout = () => AbortSignal.timeout(10_000);

function assertPublicHttps(value) {
  let url;
  try { url = new URL(value); } catch { throw new Error('url must be an absolute HTTPS URL.'); }
  const host = url.hostname.toLowerCase().replace(/\.$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.port && url.port !== '443') {
    throw new Error('Only credential-free HTTPS URLs on the default port are supported.');
  }
  if (!host.includes('.') || host === 'localhost' || host.endsWith('.localhost') || host.endsWith('.local')
    || host.endsWith('.internal') || /^[0-9.]+$/.test(host) || host.includes(':')
    || host === 'metadata.google.internal' || host.endsWith('.test')) {
    throw new Error('Local, private, IP-literal, and reserved hosts are not supported.');
  }
  url.hash = '';
  return url;
}

function parseJsonOrSse(body, contentType) {
  if (body.length > MAX_RESPONSE_CHARS) throw new Error('Remote MCP response exceeded the 1.5 MB limit.');
  if (!contentType?.includes('text/event-stream')) {
    try { return JSON.parse(body); } catch { throw new Error('Remote MCP endpoint returned invalid JSON.'); }
  }
  for (const line of body.split(/\r?\n/)) {
    if (!line.startsWith('data:')) continue;
    const data = line.slice(5).trim();
    if (!data || data === '[DONE]') continue;
    try { return JSON.parse(data); } catch { /* continue to the next SSE data record */ }
  }
  throw new Error('Remote MCP SSE response contained no JSON-RPC data record.');
}

async function rpc(url, request, { protocol, sessionId } = {}) {
  const headers = new Headers({
    'content-type': 'application/json',
    accept: 'application/json, text/event-stream',
    'mcp-protocol-version': protocol,
    'mcp-method': request.method,
  });
  if (sessionId) headers.set('mcp-session-id', sessionId);
  const response = await fetch(url, {
    method: 'POST', headers, body: JSON.stringify(request), redirect: 'manual', signal: timeout(),
  });
  if (response.status >= 300 && response.status < 400) throw new Error('Remote MCP endpoint redirected; redirects are not followed.');
  const body = await response.text();
  if (response.status < 200 || response.status >= 300) {
    let detail = body.slice(0, 240);
    try { detail = JSON.parse(body)?.error?.message ?? detail; } catch { /* retain bounded text */ }
    const error = new Error(`Remote MCP HTTP ${response.status}: ${detail}`);
    error.httpStatus = response.status;
    throw error;
  }
  const result = parseJsonOrSse(body, response.headers.get('content-type'));
  if (request.id !== undefined && result?.error) throw new Error(`Remote MCP ${result.error.code}: ${result.error.message}`);
  return { result, sessionId: response.headers.get('mcp-session-id') ?? sessionId, httpStatus: response.status };
}

async function listAll(url, method, protocol, sessionId, itemLimit = 250) {
  const items = [];
  let cursor;
  const key = method === 'tools/list' ? 'tools' : method === 'resources/list' ? 'resources' : 'prompts';
  for (let page = 0; page < MAX_PAGES; page++) {
    const params = cursor ? { cursor } : {};
    const response = await rpc(url, { jsonrpc: '2.0', id: page + 3, method, params }, { protocol, sessionId });
    const body = response.result?.result;
    if (!body || !Array.isArray(body[key])) {
      if (body?.error?.code === -32601) return { items, supported: false };
      throw new Error(`Remote MCP ${method} response did not include a ${key} array.`);
    }
    items.push(...body[key]);
    cursor = body.nextCursor ?? body.next_cursor;
    if (!cursor) return { items, supported: true };
    if (items.length > itemLimit) throw new Error(`Remote MCP ${key} inventory exceeds the ${itemLimit}-item probe limit.`);
  }
  throw new Error(`Remote MCP ${key} pagination exceeds ${MAX_PAGES} pages.`);
}

async function modernProbe(url) {
  const response = await rpc(url, {
    jsonrpc: '2.0', id: 1, method: 'server/discover',
    params: { protocolVersion: CURRENT_PROTOCOL, clientInfo: { name: 'mcp-contract-release-gate', version: '0.1.0' } },
  }, { protocol: CURRENT_PROTOCOL });
  const body = response.result?.result;
  if (!body || typeof body !== 'object') throw new Error('Remote server/discover returned no discovery result.');
  return { protocol: CURRENT_PROTOCOL, discovery: body, sessionId: response.sessionId };
}

async function legacyProbe(url) {
  const response = await rpc(url, {
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: {
      protocolVersion: LEGACY_PROTOCOL,
      capabilities: {},
      clientInfo: { name: 'mcp-contract-release-gate', version: '0.1.0' },
    },
  }, { protocol: LEGACY_PROTOCOL });
  const body = response.result?.result;
  if (!body || typeof body !== 'object' || typeof body.protocolVersion !== 'string') {
    throw new Error('Remote initialize response did not include protocolVersion.');
  }
  const sessionId = response.sessionId;
  if (sessionId) {
    const headers = new Headers({
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': body.protocolVersion,
      'mcp-method': 'notifications/initialized',
      'mcp-session-id': sessionId,
    });
    const notify = await fetch(url, {
      method: 'POST', headers,
      body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      redirect: 'manual', signal: timeout(),
    });
    if (notify.status >= 300 && notify.status < 400) throw new Error('Remote MCP endpoint redirected during initialization.');
    if (notify.status < 200 || notify.status >= 300) throw new Error(`Remote MCP initialized notification failed with HTTP ${notify.status}.`);
    await notify.body?.cancel();
  }
  return { protocol: body.protocolVersion, discovery: body, sessionId };
}

export async function probeMcpServer(value, { maxTools = 250 } = {}) {
  const url = assertPublicHttps(value);
  let handshake;
  let protocolFamily = 'modern';
  let modernError;
  try { handshake = await modernProbe(url); }
  catch (error) {
    modernError = error;
    protocolFamily = 'legacy';
    handshake = await legacyProbe(url);
  }
  const protocol = handshake.protocol;
  const sessionId = handshake.sessionId;
  const [tools, resources, prompts] = await Promise.all([
    listAll(url, 'tools/list', protocol, sessionId, Math.min(250, maxTools)),
    listAll(url, 'resources/list', protocol, sessionId),
    listAll(url, 'prompts/list', protocol, sessionId),
  ]);
  const snapshot = {
    protocolVersion: protocol,
    serverInfo: handshake.discovery.serverInfo ?? handshake.discovery.server_info ?? null,
    capabilities: handshake.discovery.capabilities ?? {},
    tools: tools.items,
    resources: resources.items,
    prompts: prompts.items,
    probe: {
      protocolFamily,
      requestedUrl: url.href,
      observedAt: new Date().toISOString(),
      endpointOrigin: url.origin,
      sessionBased: Boolean(sessionId),
      supportedLists: { tools: tools.supported, resources: resources.supported, prompts: prompts.supported },
      ...(modernError ? { modernDiscoveryError: modernError.message.slice(0, 240) } : {}),
    },
  };
  return snapshot;
}

export async function probeAndCompareMcpServer({ url, baseline } = {}) {
  const candidate = await probeMcpServer(url);
  if (!baseline) return { candidate, comparison: null };
  return { candidate, comparison: compareMcpContracts({ baseline, candidate }) };
}
