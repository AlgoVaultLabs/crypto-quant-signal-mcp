# Connect AlgoVault to Cline

Add AlgoVault as a remote MCP server to Cline, the VSCode coding agent. Streamable-HTTP transport; setup ≤2 minutes.

## Setup

<!-- BUILD:client-cline-setup:start -->
**Cline CLI:** `cline mcp add algovault "https://api.algovault.com/mcp?src=docs" --transport http --yes`

**VS Code extension:** add this block to `cline_mcp_settings.json`. [Cline's guide](https://docs.cline.bot/mcp/mcp-overview) shows how to open the file.

```json
{
  "mcpServers": {
    "algovault": {
      "type": "streamableHttp",
      "url": "https://api.algovault.com/mcp?src=docs",
      "headers": {
        "Authorization": "Bearer ${env:AV_API_KEY}",
        "X-AlgoVault-Track-Token": "int-cline"
      },
      "disabled": false,
      "autoApprove": []
    }
  }
}
```

`type: "streamableHttp"` is the modern transport (recommended). The legacy `"sse"` type still works but is being deprecated upstream.
<!-- BUILD:client-cline-setup:end -->

## Example: get a BTC trade call

In a Cline thread, type *"Use AlgoVault to check ETH 1h."* Cline lists the tools available, selects `get_trade_call`, and returns the parsed verdict.

Cline can also wire AlgoVault into multi-step plans — *"If ETH 1h is BUY, write a Python script that opens a long position via ccxt."*

## Troubleshooting

<!-- BUILD:client-cline-trouble:start -->
- **`streamableHttp` transport not supported** — update Cline to v3.x or later. v2.x only supports SSE.
- **"Server not initialized"** — first call needs the MCP handshake; Cline handles this automatically on `streamableHttp`. If you see this, switch `type` to `streamableHttp` (NOT `sse`).
- **`autoApprove` not respected** — Cline asks before each tool call by default. Add tool names to `autoApprove` (e.g. `["get_trade_call"]`) to pre-approve.
- **Cline can't find `cline_mcp_settings.json`** — the path varies by OS. [Cline's guide](https://docs.cline.bot/mcp/mcp-overview) shows how to open it.
- **Tool calls silently rejected on free tier** — your free-tier counter is full (20 calls a month without a key; a free key gives 200 and 100/day; the monthly counter resets at the UTC month boundary and the daily one at 00:00 UTC). Remove the `headers` block if you accidentally left an empty Bearer; or upgrade at `algovault.com/account` for Starter (10,000/mo, 1,000/day).
<!-- BUILD:client-cline-trouble:end -->

## FAQ

**Cline vs Continue.dev?** Both are VSCode coding agents. Cline supports MCP natively. Continue.dev's MCP support is community-driven.

<!-- BUILD:client-cline-free:start -->
**Free tier?** Yes. Remove the `headers` field: 20 calls a month without a key; a free key gives 200 (100/day).
<!-- BUILD:client-cline-free:end -->

**SSE vs streamableHttp?** `streamableHttp` is the modern transport. AlgoVault MCP supports both, but new setups should use `streamableHttp`.

**Auto-approve safe?** Auto-approve is convenient for trusted servers. AlgoVault is read-only (no order placement), so auto-approving its tools won't trigger side effects.

## Next steps

Test AlgoVault in your VSCode workflow today. Free tier, no signup. [See the verified track record](https://algovault.com/track-record).
