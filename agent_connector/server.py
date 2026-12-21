#!/usr/bin/env python3
"""MCP server for the Guarded Agent Wallet (stdio, testnet only).

Exposes the real Vault #7 on Stellar testnet as MCP tools, so any MCP
client (Claude Desktop, an agent harness, a scripted agent) can use the
wallet — with the vault's caps, allowlist and fail-closed price guard
bounding what the agent can do, even if the agent's key leaks.

Agent mode (Phase 4, per-agent session keys): set AGENT_IDENTITY to an
identity stem (e.g. ``agent-demo``) and GUARDED_VAULT_ID to the vault
the agent may spend from. The server then signs with the AGENT's key
and ``pay`` calls the vault's ``agent_pay`` — the agent's own caps,
daily cap and expiry are enforced on top of the vault's, and the owner
key is never loaded. ``get_limits`` reports both the vault caps and
the agent's own caps + expiry. See docs/AGENT_KEYS.md.

Tools (all live, no mocks):
- get_balance: vault / owner / merchant USDC balances.
- get_guard_status: live Reflector + RedStone prices/ages/deviation,
  guard config, and the verdict (None = a pay would clear the guard).
- get_limits: caps, spent_today, headroom, allowlist, expiry, revoke state.
- pay: pay USDC from the vault to an allowlisted recipient. Preflight
  (guard + policy) -> explicit simulation -> broadcast. Blocked pays
  return a structured error and are never broadcast.

Run with the repo venv (it holds stellar-sdk + the mcp SDK):
    ~/workspace/.stellar-venv/bin/python agent_connector/server.py
For an MCP client, see agent_connector/README.md (Claude Desktop config).

Safety: testnet only. The server signs with the owner's LOCAL Stellar
identity (``~/.config/stellar/identity/guarded-owner.toml``); the secret
is derived in-memory and never printed. The server logs to stderr only —
stdout is the MCP protocol stream.
"""
import json
import logging
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import vault as vault_core  # noqa: E402
from vault import VaultError  # noqa: E402

logging.basicConfig(level=logging.INFO, stream=sys.stderr)
log = logging.getLogger("guarded-agent-wallet-mcp")

try:
    from mcp.server.mcpserver import MCPServer
except ImportError:  # pragma: no cover - mcp<2 fallback
    from mcp.server.fastmcp import FastMCP as MCPServer

mcp = MCPServer(
    "guarded-agent-wallet",
    instructions=(
        "Guarded Agent Wallet tools for Stellar testnet. Every payment goes "
        "through Vault #7's guarded pay: policy caps, recipient allowlist, "
        "and a fail-closed price guard (Reflector + RedStone). A missing, "
        "stale, or disputed price blocks the payment — it never skips the "
        "check. Testnet only, no real funds."
    ),
)


def _ok(payload: dict) -> str:
    return json.dumps({"ok": True, **payload}, indent=2, default=str)


def _err(reason: str, message: str) -> str:
    return json.dumps({"ok": False, "reason": reason, "error": message},
                      indent=2)


@mcp.tool()
def get_balance() -> str:
    """Live Vault #7 / owner / merchant USDC balances on Stellar testnet."""
    try:
        return _ok(vault_core.get_balance())
    except Exception as exc:  # noqa: BLE001 - surfaced to the MCP client
        log.exception("get_balance failed")
        return _err("error", str(exc))


@mcp.tool()
def get_guard_status() -> str:
    """Live oracle prices/ages/deviation, guard config, and the verdict.

    verdict is null when a pay would clear the guard, otherwise a reason
    symbol (missing / nonpositive / stale / deviation / unconfigured).
    """
    try:
        return _ok(vault_core.get_guard_status())
    except Exception as exc:  # noqa: BLE001
        log.exception("get_guard_status failed")
        return _err("error", str(exc))


@mcp.tool()
def get_limits() -> str:
    """Live caps, spent_today, daily headroom, allowlist, expiry, revoke state."""
    try:
        return _ok(vault_core.get_limits())
    except Exception as exc:  # noqa: BLE001
        log.exception("get_limits failed")
        return _err("error", str(exc))


@mcp.tool()
def pay(recipient: str, amount_usdc: str) -> str:
    """Pay amount_usdc USDC from the vault to an allowlisted recipient.

    Owner mode (default): signs with the owner's key, calls ``pay``.
    Agent mode (AGENT_IDENTITY set): signs with the agent's key, calls
    ``agent_pay`` — the agent's own caps/expiry are enforced on top of
    the vault's. The vault enforces its policy caps, allowlist, and
    fail-closed price guard before any payment settles. Blocked pays
    are never broadcast: the result has ok=false and a reason (stale /
    deviation / per_tx_cap / daily_cap / recipient / revoked / expired /
    agent_not_authorized / agent_expired / agent_per_tx_cap /
    agent_daily_cap / revert). Demo amount is 0.01 USDC; the per-tx
    cap is 5 USDC (agent keys may be lower).
    """
    try:
        return _ok(vault_core.pay(recipient, amount_usdc))
    except VaultError as exc:
        log.info("pay blocked: %s: %s", exc.reason, exc.message)
        return _err(exc.reason, exc.message)
    except Exception as exc:  # noqa: BLE001
        log.exception("pay failed")
        return _err("error", str(exc))


def main() -> None:
    log.info("guarded-agent-wallet MCP server starting (stdio, testnet)")
    mcp.run(transport="stdio")


if __name__ == "__main__":
    main()
