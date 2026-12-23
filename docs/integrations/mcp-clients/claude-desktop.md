# Connect AlgoVault to Claude Desktop

Add AlgoVault's MCP tools to Claude Desktop as a custom connector. ≤5 minutes; works on the free tier (20 calls a month without a key; a free key gives 200, up to 100/day).

## Setup

<!-- BUILD:client-claude-desktop-setup:start -->
Two ways. Add to Claude is the quickest.

**1. Add to Claude (recommended).**

**[Add to Claude](https://claude.ai/customize/connectors?modal=add-custom-connector&connectorName=AlgoVault&connectorUrl=https%3A%2F%2Fapi.algovault.com%2Fmcp%3Fsrc%3Ddocs)**

Opens Claude with the AlgoVault name and URL filled in. Nothing is added until you confirm. One add covers Claude on the web, desktop and mobile.

If Claude asks you to sign in, it's free. Use your subscription email and your paid plan applies.

Added AlgoVault before and can't sign in? Remove it and add it again.

**2. Config file.** Edit `~/Library/Application Support/Claude/claude_desktop_config.json` (macOS) or `%APPDATA%\Claude\claude_desktop_config.json` (Windows):

```json
{
  "mcpServers": {
    "algovault": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://api.algovault.com/mcp?src=docs",
               "--header", "Authorization:${AUTH_HEADER}",
               "--header", "X-AlgoVault-Track-Token:int-claude-desktop"],
      "env": { "AUTH_HEADER": "Bearer av_live_…" }
    }
  }
}
```

Set your key in the env block. Free tier: put a free key in the `Authorization` header for 200 calls a month. Or drop it and the env block to try 20 calls. Keep the `X-AlgoVault-Track-Token` header either way.
<!-- BUILD:client-claude-desktop-setup:end -->

## Example: get a BTC trade call

Ask Claude: *"Get me a trade call for BTC on the 1h timeframe."* Claude returns the parsed verdict (call, confidence, regime, indicators) without you seeing raw API JSON.

## Troubleshooting

- **AlgoVault's tools don't appear** — start a new chat and ask for a BTC trade call. Still missing? See [Anthropic's guide](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).
- **Authorization failed** — confirm `AUTH_HEADER` is set in the JSON env block as `Bearer av_live_…`. Claude Desktop spawns the MCP process in its own env scope.
- **No answer from AlgoVault** — try the config file above.
- **`npx not found`** (config file) — install Node 20+ (`brew install node` on macOS). Claude Desktop spawns `npx` via PATH.

## FAQ

**Do I need an API key for the free tier?** No. 20 calls a month without a key; a free key gives 200 (100/day).

**Which tier ships with Claude Desktop?** AlgoVault's free tier covers every coin and every timeframe. Paid tiers start at $9.99/mo (10,000 calls/mo, 1,000/day).

**Does one add cover claude.ai and the desktop app?** Yes. Claude keeps connectors with your account. The config file is for the desktop app only.

**How do I see my call usage?** Visit `algovault.com/account` with your API key. Live counters update within seconds.

## Next steps

Try it free: get a BTC trade call in Claude Desktop right now. No signup. [Verify the track record on-chain](https://algovault.com/track-record).
