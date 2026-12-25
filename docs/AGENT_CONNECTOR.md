# Agent Connector — how an agent connects to the Guard Orbit

> **There is no API key.** There is no API server and no API key system in
> this project. An agent connects by running the MCP server in
> `agent_connector/`, which signs with a **local** Stellar key and calls
> the vault's guarded `pay` (owner mode) or `agent_pay` (agent mode) on
> Stellar testnet. The vault's caps, allowlist and fail-closed price
> guard bound what the agent can do, even if the agent's key leaks.

## Two modes

- **Owner mode (default):** the server signs with the owner's local
  key (`~/.config/stellar/identity/guarded-owner.toml`) and calls
  `pay` on Vault #7 (`CDGSYZ72HPEUFCJH2W7FWUN4K3S4YZXTUG6YZ2NF4YQVRH5FHOQYVVOP`).
  The agent acts with the owner's full key — use it only for the
  owner's own operations.
- **Agent mode (Phase 4, per-agent session keys):** set
  `AGENT_IDENTITY=agent-demo` and `GUARDED_VAULT_ID=<vault>` before
  starting the server. It then signs with the AGENT's key and calls
  `agent_pay` — the agent's own per-tx cap, daily cap and expiry are
  enforced on top of the vault's, and the owner key is never loaded.
  `get_limits` reports BOTH the vault caps and the agent's own caps +
  expiry. This is the mode agents should run in. Full design:
  `docs/AGENT_KEYS.md`.

## The connection, in one paragraph

The agent (Claude Desktop, an agent harness, or the scripted
`demo_agent.py` / `demo_agent_keys.py`) spawns `agent_connector/server.py` over MCP stdio. The
server exposes four tools — `get_balance`, `get_guard_status`,
`get_limits`, `pay` — all of which call the real vault
(Vault #7 by default, or `GUARDED_VAULT_ID` in agent mode) on Stellar
testnet via `stellar-sdk`. A pay goes: preflight (guard verdict + policy)
→ explicit simulation → broadcast. The signing identity lives only in
`~/.config/stellar/identity/<stem>.toml`; the secret is derived
in-memory and never printed, logged, or returned by any tool.

## Why this is safe to hand to an agent

- The agent never sees the owner's secret — only the MCP server process
  holds it in memory, and only on the machine the owner runs it on.
- The agent cannot exceed the vault: per-tx cap 5 USDC, daily cap
  20 USDC, allowlist-only recipients, instant revoke.
- The agent cannot pay on a bad price: a missing, stale, or disputed
  price fail-closes the pay (`PriceGuardBlocked`, error #12). The bound
  is never loosened silently to force a pay through.
- A blocked pay is never broadcast — the tool returns
  `{ok: false, reason, error}` instead of a tx hash.

## Run it

```sh
# Demo agent (proves the whole path live on testnet):
~/workspace/.stellar-venv/bin/python agent_connector/demo_agent.py

# Demo agent, agent mode (Phase 4 session keys, Vault #9):
~/workspace/.stellar-venv/bin/python agent_connector/demo_agent_keys.py

# MCP server alone (stdio — run it from an MCP client):
~/workspace/.stellar-venv/bin/python agent_connector/server.py

# MCP server alone, agent mode:
AGENT_IDENTITY=agent-demo GUARDED_VAULT_ID=CDGU6FRRCWBASPUKLOHJZAB4COFJWIPOQTYCAT7QZYHFQSLAKVMJHT3K \
  ~/workspace/.stellar-venv/bin/python agent_connector/server.py

# Unit tests (23, no live chain calls):
~/workspace/.stellar-venv/bin/python -m unittest agent_connector.test_agent_connector -v
```

Claude Desktop config (adjust paths to your machine) — see
`agent_connector/README.md` for the exact JSON.

## Live proof (21 Dec 2026, testnet)

Demo agent run, via MCP tools only: guard at pay time Reflector
$0.99980460 (57 s old), RedStone $0.99983475 (12,317 s old), deviation
0 bps, verdict `null`. Limits 5 / 20 USDC, spent 10.03/20 USDC.
**Pay 0.01 USDC vault → merchant: tx
`afdbb92cf2997f388e87ef74dd8e73c523d8fe7a2548f6bb85a4f747c1d2d54c`,
ledger 6355064** — verified successful on Horizon. Vault 89.96 USDC,
merchant 10.13 USDC, spent 10.04/20 USDC after. Receipt in
`data/audit.json` (phase `agent-connector`).

## Live proof, agent mode (21 Dec 2026, testnet)

Demo agent-keys run, via MCP tools only (`AGENT_IDENTITY=agent-demo`,
Vault #9 `CDGU6FRRCWBASPUKLOHJZAB4COFJWIPOQTYCAT7QZYHFQSLAKVMJHT3K`):
guard at pay time Reflector $0.99978986 (299 s old), RedStone
$0.99979946 (18,389 s old), deviation 0 bps, verdict `null`. Limits:
vault 5 / 20 USDC (spent 2.00), agent 1 / 5 USDC (spent 1.00).
**Agent pay 1 USDC vault → merchant: tx
`e519c863f77fa914027c750079d1ef6dd22f526673d696f24c9188dbf3e02ff9`,
ledger 6364053** — verified successful on Horizon, source_account =
the agent address `GDEK7EG6PW5HJM2CKOE7TDP4B25274CFIUW44HEKF5KQ3BI3ZX6JYZXH`.
Vault 97.00 USDC, merchant 42.14 USDC, agent spent 2.00/5 USDC after.
Receipt in `data/audit.json` (phase `vault-9-agent-keys`). Full
design: `docs/AGENT_KEYS.md`.

## The web pay (Varial Wallet) — same vault, different signer

The website (`website/`, live at
https://guardorbit.vercel.app) also has a real Pay
flow — but with a different signer. The vault's `pay` requires the
**owner's** signature (`owner.require_auth()` in the contract), so a
visitor's Varial Wallet address cannot pay from this vault. The web flow is
therefore owner-only: connect Varial Wallet with the owner's key, and the
page builds a real Soroban `pay` invocation, simulates it, asks
Varial Wallet to sign, and submits it — showing the real tx hash or the
real revert/auth error. Anyone else sees plainly why they cannot pay.
Verified: the JS transaction-construction + simulation path was proven
in Node with the same SDK calls (tx builds, simulate returns no error,
ledger 6355093). The Varial Wallet extension handshake itself could not be
tested in this VM (no extension exists there) — try it in a real
browser with Varial Wallet installed. Without Varial Wallet, the page says so
plainly and never shows a fake pay button.
