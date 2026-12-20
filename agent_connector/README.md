# Agent Connector — Guarded Agent Wallet (MCP, testnet)

The vault is a smart contract. This is how an agent actually connects to
it: **not with an API key** — there is no API server and no API key system
in this project. The agent runs the MCP server below, which signs with the
owner's **local** Stellar key and calls the vault's guarded `pay` on
Stellar testnet. The vault's caps, allowlist and fail-closed price guard
bound what the agent can do, even if the agent's key leaks.

## What it is

`agent_connector/` — an MCP server (stdio) plus a scripted demo agent:

| File | What it does |
|---|---|
| `vault.py` | Core vault operations: balances, guard status, limits, guarded pay. Reuses `scripts/guard_data.py` + the signing pattern from `scripts/testnet-invoke.py`. |
| `server.py` | The MCP server. 4 tools: `get_balance`, `get_guard_status`, `get_limits`, `pay`. |
| `demo_agent.py` | A scripted agent that drives the MCP server over stdio: guard check → limits check → pay 0.01 USDC → Horizon verification. |
| `test_agent_connector.py` | 14 unit tests (no live chain calls). |

## Tools

- **get_balance** — live Vault #7 / owner / merchant USDC balances.
- **get_guard_status** — live Reflector + RedStone prices/ages/deviation,
  guard config, and the verdict (`null` = a pay would clear the guard,
  otherwise a reason symbol: `missing` / `nonpositive` / `stale` /
  `deviation` / `unconfigured`).
- **get_limits** — per-tx cap, daily cap, spent_today, headroom, allowlist,
  expiry, revoke state, pending cap raises.
- **pay(recipient, amount_usdc)** — pay USDC from Vault #7 to an
  allowlisted recipient. Preflight (guard + policy) → explicit simulation
  → broadcast. Blocked pays return `{ok: false, reason, error}` and are
  never broadcast. Demo amount is 0.01 USDC; the per-tx cap is 5 USDC.

## Run it

Prerequisites: the repo venv, which holds `stellar-sdk` 17.0.2 and the
`mcp` SDK 2.4.0 (`~/workspace/.stellar-venv` on this machine; recreate
with `python3 -m venv` + `pip install stellar-sdk mcp` elsewhere). The
owner identity must exist at `~/.config/stellar/identity/guarded-owner.toml`
— the secret is derived in-memory and never printed.

```sh
# Demo agent (proves the whole path live on testnet):
~/workspace/.stellar-venv/bin/python agent_connector/demo_agent.py

# MCP server alone (stdio — run it from an MCP client, not by hand):
~/workspace/.stellar-venv/bin/python agent_connector/server.py

# Unit tests (no live chain calls):
~/workspace/.stellar-venv/bin/python -m unittest agent_connector.test_agent_connector -v
```

## Claude Desktop config

Add to your Claude Desktop MCP settings (adjust the paths to your machine):

```json
{
  "mcpServers": {
    "guarded-agent-wallet": {
      "command": "/home/hatch/workspace/.stellar-venv/bin/python",
      "args": ["/home/hatch/workspace/goals/stellar-full-orbit-guarded-agent-wallet/files/guarded-agent-wallet/agent_connector/server.py"]
    }
  }
}
```

Any MCP client works the same way: spawn `server.py` over stdio with the
venv python. The server logs to stderr only — stdout is the MCP stream.

## Live proof (21 Dec 2026, testnet)

Demo agent run, via MCP tools only:

- Guard at pay time: Reflector $0.99980460 (57 s old), RedStone
  $0.99983475 (12,317 s old), deviation 0 bps, verdict `null` (would pass).
- Limits: per-tx cap 5 USDC, daily cap 20 USDC, spent 10.03/20 USDC.
- **Pay 0.01 USDC vault → merchant: tx
  `afdbb92cf2997f388e87ef74dd8e73c523d8fe7a2548f6bb85a4f747c1d2d54c`,
  ledger 6355064** — verified successful on Horizon. Vault 89.96 USDC,
  merchant 10.13 USDC, spent 10.04/20 USDC after.
- Receipt appended to `data/audit.json` (phase `agent-connector`).

## Safety

- Testnet only. No mainnet, no real funds.
- The server signs with the owner's local key. Whoever runs the server
  can spend within the vault's caps — that is the point of the vault:
  caps + allowlist + guard limit the blast radius if the agent (or its
  key) is compromised. The owner can revoke instantly (`revoke` via
  `scripts/testnet-invoke.py`).
- Blocked pays are never broadcast. A stale/missing/disputed price
  fail-closes; the bound is never loosened silently to force a pay.
- No secrets in files, logs, or commits. Only public keys, contract IDs
  and tx hashes are returned by the tools.
