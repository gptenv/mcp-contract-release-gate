import test from 'node:test';
import assert from 'node:assert/strict';
import { probeMcpServer } from '../probe.mjs';

for (const url of ['http://example.com/mcp', 'https://localhost/mcp', 'https://127.0.0.1/mcp', 'https://user:pass@example.com/mcp', 'https://example.local/mcp']) {
  test(`rejects unsafe probe URL ${url}`, async () => assert.rejects(() => probeMcpServer(url), /HTTPS|Local, private/));
}

test('probes a legacy MCP endpoint and collects its contract', async () => {
  const originalFetch = globalThis.fetch;
  globalThis.fetch = async (_url, init) => {
    const request = JSON.parse(init.body);
    const answer = request.method === 'server/discover'
      ? { error: { code: -32601, message: 'method not found' } }
      : request.method === 'initialize'
        ? { result: { protocolVersion: '2025-11-25', capabilities: { tools: {} }, serverInfo: { name: 'fixture', version: '1.0.0' } } }
        : request.method === 'tools/list'
          ? { result: { tools: [{ name: 'search', inputSchema: { type: 'object' } }] } }
          : request.method === 'resources/list'
            ? { result: { resources: [] } }
            : { result: { prompts: [] } };
    return new Response(JSON.stringify({ jsonrpc: '2.0', id: request.id, ...answer }), { status: 200, headers: { 'content-type': 'application/json' } });
  };
  try {
    const snapshot = await probeMcpServer('https://public.example/mcp');
    assert.equal(snapshot.probe.protocolFamily, 'legacy');
    assert.equal(snapshot.serverInfo.name, 'fixture');
    assert.equal(snapshot.tools[0].name, 'search');
    assert.deepEqual(snapshot.resources, []);
  } finally { globalThis.fetch = originalFetch; }
});
