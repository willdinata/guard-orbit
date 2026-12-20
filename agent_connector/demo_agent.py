#!/usr/bin/env python3
"""Demo agent for the Guarded Agent Wallet — drives the MCP server for real.

A scripted agent that talks to agent_connector/server.py over MCP stdio
(the same way Claude Desktop or any MCP client would) and:
  1. lists the tools,
  2. checks the guard status (aborts honestly if the guard would block —
     it never loosens the bound to force a pay through),
  3. checks limits / headroom,
  4. pays 0.01 USDC to the merchant through Vault #7,
  5. verifies the tx on Horizon and the balances after.

Run with the repo venv (it holds stellar-sdk + the mcp SDK):
    ~/workspace/.stellar-venv/bin/python agent_connector/demo_agent.py

Testnet only. The pay is 0.01 USDC to the demo merchant. The receipt is
appended to data/audit.json (phase "agent-connector").
"""
import asyncio
import json
import os
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

import guard_data  # noqa: E402
from guard_data import MERCHANT, format_usdc  # noqa: E402

from mcp import ClientSession  # noqa: E402
from mcp.client.stdio import StdioServerParameters, stdio_client  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
SERVER = ROOT / "agent_connector" / "server.py"
AMOUNT_USDC = "0.01"


def _tool_text(result) -> str:
    return "".join(
        block.text for block in result.content
        if getattr(block, "type", None) == "text"
    )


async def main() -> int:
    print("Guarded Agent Wallet — demo agent (MCP, testnet)")
    print(f"server: {SERVER}")
    params = StdioServerParameters(
        command=sys.executable,
        args=[str(SERVER)],
        # env=None would spawn the server with an EMPTY environment, so it
        # loses HTTPS_PROXY and cannot reach Soroban RPC from this VM.
        # Inherit the parent environment (the same thing most MCP clients do).
        env=dict(os.environ),
    )
    async with stdio_client(params) as (read, write):
        async with ClientSession(read, write) as session:
            await session.initialize()
            tools = await session.list_tools()
            print(f"tools: {[t.name for t in tools.tools]}")

            print("\n1. guard status")
            guard = json.loads(_tool_text(
                await session.call_tool("get_guard_status", {})))
            print(json.dumps(guard, indent=2))
            if not guard.get("ok"):
                print("ABORT: guard status call failed.")
                return 1
            if guard.get("verdict") is not None:
                print(f"ABORT: live guard would block ('{guard['verdict']}'). "
                      "The pay would correctly fail-closed. Wait for a fresh "
                      "tick — this demo never loosens the bound.")
                return 1

            print("\n2. limits")
            limits = json.loads(_tool_text(
                await session.call_tool("get_limits", {})))
            print(f"per-tx cap: {limits['per_tx_cap_usdc']} USDC, "
                  f"daily cap: {limits['daily_cap_usdc']} USDC, "
                  f"spent today: {limits['spent_today_usdc']} USDC, "
                  f"headroom: {limits['headroom_usdc']} USDC")
            print(f"allowlist: {limits['allowlist']}")
            if MERCHANT not in limits["allowlist"]:
                print("ABORT: merchant is not on the allowlist.")
                return 1

            print(f"\n3. pay {AMOUNT_USDC} USDC -> merchant {MERCHANT}")
            result = json.loads(_tool_text(await session.call_tool(
                "pay", {"recipient": MERCHANT, "amount_usdc": AMOUNT_USDC})))
            print(json.dumps(result, indent=2))
            if not result.get("ok"):
                print(f"ABORT: pay was blocked ('{result.get('reason')}'): "
                      f"{result.get('error')}")
                return 1

            tx_hash, ledger = result["tx_hash"], result["ledger"]
            print(f"\n4. verify on Horizon: tx {tx_hash} ledger {ledger}")
            seen = guard_data.horizon_tx_ledger(tx_hash, timeout_s=30)
            print(f"   Horizon ledger for tx: {seen}")
            if seen is None:
                print("   WARNING: tx not visible on Horizon yet (may need a moment).")
            balances = json.loads(_tool_text(
                await session.call_tool("get_balance", {})))
            print(f"   vault balance after: {balances['vault_balance_usdc']} USDC")
            print(f"   merchant balance after: {balances['merchant_usdc']} USDC")

            state = guard_data.fetch_vault_state()
            guard_data.append_entry({
                "phase": "agent-connector", "kind": "good",
                "amount": 100_000, "amount_usdc": format_usdc(100_000),
                "outcome": "success", "reason": None,
                "tx_hash": tx_hash, "ledger": ledger,
                "guard": {"max_staleness_a": 3600, "max_staleness_b": 43200,
                          "max_deviation_bps": 200,
                          "reflector_price_usd": guard.get("reflector_price_usd"),
                          "reflector_age_s": guard.get("reflector_age_s"),
                          "redstone_price_usd": guard.get("redstone_price_usd"),
                          "redstone_age_s": guard.get("redstone_age_s"),
                          "deviation_bps": guard.get("deviation_bps")},
                "vault_balance_after": state["balance"],
                "spent_today_after": state["spent_today"],
                "note": ("Demo agent pay via the MCP server (agent_connector): "
                         "guard check -> limits check -> guarded pay 0.01 USDC "
                         "to the merchant through Vault #7."),
            })
            print(f"\nDONE: pay {tx_hash} ledger {ledger}")
            print(f"explorer: {result['explorer_url']}")
            print(f"audit log: {guard_data.AUDIT_PATH}")
            return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
