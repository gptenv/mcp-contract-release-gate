import test from 'node:test';
import assert from 'node:assert/strict';
import { probeMcpServer } from '../probe.mjs';

for (const url of ['http://example.com/mcp', 'https://localhost/mcp', 'https://127.0.0.1/mcp', 'https://user:pass@example.com/mcp', 'https://example.local/mcp']) {
  test(`rejects unsafe probe URL ${url}`, async () => assert.rejects(() => probeMcpServer(url), /HTTPS|Local, private/));
}
