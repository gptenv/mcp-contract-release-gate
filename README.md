# MCP Contract Release Gate

An MCP server contract diff and release gate for teams that need to know when a tool, prompt, resource, JSON Schema, or protocol change can break existing agents.

## What it does

- Compares saved MCP discovery snapshots (tools, resources, prompts, input/output schemas, capabilities, protocol and server identity).
- Reports breaking, review and compatible changes with a semver recommendation and focused test plan.
- Probes a public HTTPS MCP endpoint without calling any tools, then compares the discovered contract with a saved baseline.
- Produces JSON suitable for CI and release evidence.
- Rejects redirects and common local/private/reserved URL forms. Requests are bounded and are not stored.

Some Cloudflare `workers.dev` targets can return Cloudflare routing error 1042 when a Worker probes another Worker through its public hostname. For those targets, use an exported baseline or a custom-domain endpoint that accepts the request path.

Schema rules are conservative. Composed schema edits and output schema changes require human review. This is a release aid, not a formal proof of behavioral compatibility.

## Free trial and paid route

`POST /v1/release-gate-preview` and `POST /v1/probe-release-gate-preview` are free and stateless, limited to 10 tools per snapshot/probe. Full REST reports accept up to 250 tools and cost **$0.10 USDC on Base** using x402. A 402 response includes the payment requirements. The Worker receives no file upload and stores no snapshots.

The root page provides a browser-readable overview. `GET /openapi.json` documents the HTTP API. No recurring subscription is required; this is pay per report. `POST /v1/stripe-checkout` and `POST /v1/stripe-report` implement optional one-time Stripe Checkout at $1.00 USD per report, but require the SaladFinder account's `STRIPE_SECRET_KEY` Worker secret. Until that account connection is reauthenticated and the key is configured, the Stripe route returns 503 and only x402 is available for automatic API access.

## Run locally

```sh
npm install
npm test
npm run dev
```

To deploy, authenticate Wrangler and run `npm run deploy`. The Worker requires the configured `PAY_TO` address and uses the public PayAI x402 facilitator. Set secrets only through Wrangler secrets; do not commit them.

Example snapshot comparison:

```sh
curl -sS https://YOUR-WORKER/v1/release-gate-preview \
  -H 'content-type: application/json' \
  -d '{"baseline":{"tools":[{"name":"search","inputSchema":{"type":"object","properties":{"query":{"type":"string"}}}}]},"candidate":{"tools":[{"name":"search","inputSchema":{"type":"object","properties":{"query":{"type":"string"}},"required":["query"]}}]}}'
```

## MCP tool server

`mcp-server.mjs` exports `createMcpServer()` for stdio integrations. It exposes the free bounded preview tools. Full paid API use is at the Worker REST endpoint so payment remains explicit and enforceable.

## Payment destinations

- Base/EVM x402 receiver: `0x8CDcbCAC0453b1e94aFf0DDB552d409fea6b7F9F`
- Bitcoin: `bc1q7x4n86m5u8lkekzlqjwqnx2fdjdzm0elgwuud5`
- Interac e-Transfer or PayPal: `jeremy@jeremycarter.ca`

Manual payments cannot be automatically matched to API calls; arrange access with a transaction reference.

## License

MIT. See [LICENSE](LICENSE).
