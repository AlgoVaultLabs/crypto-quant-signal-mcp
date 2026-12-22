# Connect AlgoVault to Grok Build (formerly Cursor)

Drop AlgoVault into Grok Build's IDE agent. Live trade calls inside your editor while you write strategy code.

## Setup

<!-- BUILD:client-cursor-setup:start -->
**[Add to Grok Build](cursor://anysphere.cursor-deeplink/mcp/install?name=algovault&config=eyJ1cmwiOiJodHRwczovL2FwaS5hbGdvdmF1bHQuY29tL21jcD9zcmM9ZG9jcyIsImhlYWRlcnMiOnsiWC1BbGdvVmF1bHQtVHJhY2stVG9rZW4iOiJpbnQtY3Vyc29yIn19)**

Opens Grok Build, which asks before it installs. You need the app on this computer.

Or edit `~/.cursor/mcp.json` (global, all projects) or `.cursor/mcp.json` in the project root (per-project, commit-friendly). Grok Build still uses the Cursor file names.

```json
{
  "mcpServers": {
    "algovault": {
      "url": "https://api.algovault.com/mcp?src=docs",
      "headers": {
        "Authorization": "Bearer ${env:AV_API_KEY}",
        "X-AlgoVault-Track-Token": "int-cursor"
      }
    }
  }
}
```

Set `AV_API_KEY` in your shell. Restart Grok Build. Its agent now has AlgoVault's tools in any prompt.
<!-- BUILD:client-cursor-setup:end -->

## Example: get a BTC trade call

Ask Grok Build's agent: *"Use AlgoVault to check BTC at 4h."* It invokes `get_trade_call` and returns the verdict (call, confidence, regime, indicators) inline.

Grok Build's coding agent can also chain AlgoVault calls into strategy-code edits — ask *"If BTC 4h is BUY, add a long entry at the current bar in `strategy.py`."*

## Troubleshooting

<!-- BUILD:client-cursor-trouble:start -->
- **AlgoVault's tools don't show up** — restart Grok Build. The `mcp.json` is read at app launch.
- **`${env:AV_API_KEY}` not interpolated** — Grok Build reads env vars from the shell that launched it (macOS Launchpad vs terminal differ). Set the key in `/etc/launchd.conf` or use `launchctl setenv` on macOS.
- **Network timeout** — AlgoVault MCP is hosted at `api.algovault.com`. Check VPN/firewall.
- **`401 unauthorized`** — confirm the Bearer key shape: `av_live_…` for paid; free tier needs NO header (delete the `headers` block entirely).
- **Tools appear once then disappear** — your `mcp.json` may have invalid JSON (trailing comma, unquoted key). Grok Build silently drops servers it can't parse. Validate via `jq . ~/.cursor/mcp.json`. Fix the parse error and restart.
<!-- BUILD:client-cursor-trouble:end -->

## FAQ

<!-- BUILD:client-cursor-faq:start -->
**Free tier OK?** Yes. Remove the `headers` block from `mcp.json`: 20 calls a month without a key; a free key gives 200 (100/day), every coin + timeframe.

**Per-project vs global?** Per-project (`.cursor/mcp.json`) is commit-friendly — teammates inherit. Global is private.
<!-- BUILD:client-cursor-faq:end -->

## Next steps

Pull live signals into your strategy code, mid-edit. [Verify the track record on-chain](https://algovault.com/track-record).
