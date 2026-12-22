# Connect AlgoVault to ZCode (GLM)

Add AlgoVault to Z.ai's GLM harness as a remote MCP server.

## Setup

<!-- BUILD:client-glm-zcode-setup:start -->
Add AlgoVault as a remote MCP server: `https://api.algovault.com/mcp?src=docs`. Setup steps: [ZCode's guide](https://zcode.z.ai/en/docs/mcp-services).

On a paid plan, add the header `Authorization: Bearer av_live_…`.
<!-- BUILD:client-glm-zcode-setup:end -->

## Example: get a BTC trade call

Ask ZCode: *"Use AlgoVault to check BTC at 4h."* It invokes `get_trade_call` and returns call, confidence, regime and the drivers behind them.

## Troubleshooting

- **Server shows as disconnected** — confirm the type is `HTTP`, not `SSE` or `stdio`.
- **`401 unauthorized`** — check the key shape (`av_live_…`). Free tier needs no `Authorization` header.
- **Network timeout** — AlgoVault is hosted at `api.algovault.com`. Check VPN or firewall rules.

## FAQ

**Free tier OK?** Yes. Skip the `Authorization` header: 20 calls a month without a key; a free key gives 200 (100/day), every coin and timeframe.

**Is this the same as the Z.ai API route?** No. ZCode is the app; the API route dials AlgoVault server-side with no client.

**HTTP or SSE?** HTTP. AlgoVault speaks Streamable HTTP, which is the current transport.

**Which tools appear?** The same set every client gets, including `get_trade_call`, `scan_funding_arb` and `get_market_regime`.

## Next steps

Ask ZCode for a verdict before your next entry. [Verify the track record on-chain](https://algovault.com/track-record).
