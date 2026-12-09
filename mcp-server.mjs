import { McpServer } from '@modelcontextprotocol/server';
import { z } from 'zod';
import { previewMcpContractComparison } from './contract.mjs';
import { probeAndCompareMcpServer } from './probe.mjs';

export function createMcpServer() {
  const server = new McpServer({ name: 'MCP Contract Release Gate', version: '0.1.0' });
  const snapshot = z.object({}).passthrough().describe('An MCP contract snapshot with tools, resources and prompts arrays.');
  server.registerTool('compare_mcp_contracts_preview', {
    title: 'Compare MCP contracts (free preview)',
    description: 'Compare baseline and candidate MCP snapshots. Free preview is limited to 10 tools per snapshot.',
    inputSchema: { baseline: snapshot, candidate: snapshot },
  }, async ({ baseline, candidate }) => ({ content: [{ type: 'text', text: JSON.stringify(previewMcpContractComparison({ baseline, candidate }), null, 2) }] }));
  server.registerTool('probe_public_mcp_server_preview', {
    title: 'Probe public MCP server (free preview)',
    description: 'Probe a public HTTPS MCP endpoint without executing tools. Optionally compare it with a saved baseline. Redirects and nonpublic hosts are rejected.',
    inputSchema: { url: z.string().url(), baseline: snapshot.optional() },
  }, async ({ url, baseline }) => {
    const result = await probeAndCompareMcpServer({ url, baseline });
    if (result.candidate.tools.length > 10) throw new Error('Free probe is limited to 10 tools.');
    if (baseline) result.comparison = previewMcpContractComparison({ baseline, candidate: result.candidate });
    return { content: [{ type: 'text', text: JSON.stringify(result, null, 2) }] };
  });
  return server;
}
