# Connect AlgoVault to Kimi Code

<!-- BUILD:client-kimi-intro:start -->
Pull live trade verdicts into Moonshot's coding agent.
<!-- BUILD:client-kimi-intro:end -->

<!-- BUILD:client-kimi-verified:start -->
<!-- BUILD:client-kimi-verified:end -->

## Setup

<!-- BUILD:client-kimi-setup:start -->
Add AlgoVault as a remote MCP server: `https://api.algovault.com/mcp?src=docs`. Setup steps: [Kimi Code's guide](https://moonshotai.github.io/kimi-code/en/customization/mcp.html).
<!-- BUILD:client-kimi-setup:end -->

## Example: get a BTC trade call

Ask Kimi: *"Use AlgoVault to check BTC at 4h."* It invokes `get_trade_call` and returns call, confidence, regime and the drivers behind them.

## Troubleshooting

<!-- BUILD:client-kimi-trouble:start -->
- **AlgoVault not listed** — restart Kimi Code.
- **`401 unauthorized`** — check the key shape (`av_live_…`).
- **Network timeout** — AlgoVault is hosted at `api.algovault.com`. Check VPN or firewall rules.
<!-- BUILD:client-kimi-trouble:end -->

## FAQ

<!-- BUILD:client-kimi-faq:start -->
**Free tier OK?** Yes. 20 calls a month without a key; a free key gives 200 (100/day), every coin and timeframe.
<!-- BUILD:client-kimi-faq:end -->

**Which tools appear?** The same set every client gets, including `get_trade_call`, `scan_funding_arb` and `get_market_regime`.

## Next steps

Ask Kimi for a verdict before your next entry. [Verify the track record on-chain](https://algovault.com/track-record).
