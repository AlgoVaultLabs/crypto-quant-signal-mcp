# Connect AlgoVault to Claude Desktop

Add AlgoVault's MCP tools to Claude Desktop as a custom connector. ≤5 minutes; works on the free tier (20 calls a month without a key; a free key gives 200, up to 100/day).

## Setup

<!-- BUILD:client-claude-desktop-setup:start -->
Two ways: add the server by its URL, or edit a config file.

**1. By URL (recommended).** Add AlgoVault as a remote MCP server: `https://api.algovault.com/mcp?src=docs`. Setup steps: [Anthropic's guide](https://support.claude.com/en/articles/11175166-get-started-with-custom-connectors-using-remote-mcp).

If Claude asks how to sign in, choose Sign in when needed. Signing in is free. Use your subscription email and your paid plan applies.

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
