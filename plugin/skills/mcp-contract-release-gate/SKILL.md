---
name: mcp-contract-release-gate
description: Use when reviewing MCP server snapshots, tool schema changes, or release compatibility risk.
---

# MCP contract release review

Use `compare_mcp_contracts_preview` with baseline and candidate snapshots to classify contract drift and build a release test plan. Use `probe_public_mcp_server_preview` to inspect a public HTTPS MCP endpoint without running its tools, optionally passing a baseline.

Treat `breaking` as a stop-and-migrate signal. Treat `review` as requiring owner review because JSON Schema composition, output behavior, server identity and metadata can have context-specific effects. A `compatible` result only means this checker found no listed contract break; it is not proof of behavioral compatibility.

The preview supports at most 10 tools per snapshot. For a full report, send the same baseline and candidate to the Worker REST endpoint `/v1/release-gate`; full reports cost $0.10 USDC on Base via x402. For a live endpoint comparison use `/v1/probe-release-gate`. Stripe Checkout is available through `/v1/stripe-checkout` followed by `/v1/stripe-report` at $1.00 USD per report when the SaladFinder account's `STRIPE_SECRET_KEY` is configured. If checkout returns 503, Stripe setup is pending and x402 remains the automatic paid path. Do not send secrets or private endpoint URLs: probes support public HTTPS on the default port and reject redirects.
