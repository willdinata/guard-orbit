#!/usr/bin/env python3
"""Demo agent for the Guarded Agent Wallet — Phase 4 session keys (MCP).

A scripted agent that talks to agent_connector/server.py over MCP stdio
in AGENT mode (AGENT_IDENTITY=agent-demo, GUARDED_VAULT_ID=Vault #9) and:
  1. lists the tools,
  2. checks the guard status (aborts honestly if the guard would block —
     it never loosens the bound to force a pay through),
  3. checks limits — which in agent mode report BOTH the vault caps and
     the agent's own caps + expiry,
  4. pays 1 USDC to the merchant through Vault #9 via the vault's
     agent_pay, signed by the AGENT key (never the owner key),
  5. verifies the tx on Horizon — the transaction source must be the
     agent address — and the balances after.

Run with the repo venv (it holds stellar-sdk + the mcp SDK):
    ~/workspace/.stellar-venv/bin/python agent_connector/demo_agent_keys.py

Testnet only. The pay is 1 USDC (the demo agent's per-tx cap) to the
demo merchant. The receipt is appended to data/audit.json
(phase "vault-9-agent-keys"). Budget: the proof script already spent
$1 of the agent's 5 USDC daily cap; this $1 makes $2 total.
"""
import asyncio
import json
import os
import sys
from pathlib import Path

# Agent mode must be set BEFORE the server process starts (it reads the
# env at import); the stdio client inherits this process's environment.
os.environ["AGENT_IDENTITY"] = "agent-demo"
os.environ["GUARDED_VAULT_ID"] = "CDGU6FRRCWBASPUKLOHJZAB4COFJWIPOQTYCAT7QZYHFQSLAKVMJHT3K"

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "scripts"))

import guard_data  # noqa: E402
from guard_data import MERCHANT, format_usdc  # noqa: E402

from mcp import ClientSession  # noqa: E402
from mcp.client.stdio import StdioServerParameters, stdio_client  # noqa: E402

ROOT = Path(__file__).resolve().parent.parent
SERVER = ROOT / "agent_connector" / "server.py"
VAULT9 = os.environ["GUARDED_VAULT_ID"]
AGENT = "GDEK7EG6PW5HJM2CKOE7TDP4B25274CFIUW44HEKF5KQ3BI3ZX6JYZXH"
AMOUNT_USDC = "1"


def _tool_text(result) -> str:
    return "".join(
        block.text for block in result.content
        if getattr(block, "type", None) == "text"
    )


async def main() -> int:
    print("Guarded Agent Wallet — demo agent keys (MCP agent mode, testnet)")
    print(f"server: {SERVER}")
    print(f"vault: {VAULT9}")
    print(f"agent: {AGENT}")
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

            print("\n2. limits (vault caps + agent caps)")
            limits = json.loads(_tool_text(
                await session.call_tool("get_limits", {})))
            print(json.dumps(limits, indent=2))
            if limits.get("mode") != "agent":
                print("ABORT: server is not in agent mode (expected mode='agent').")
                return 1
            agent_block = limits.get("agent") or {}
            if agent_block.get("address") != AGENT or not agent_block.get("allowed"):
                print("ABORT: agent key is not allowed on this vault.")
                return 1
            print(f"agent caps: {agent_block['per_tx_cap_usdc']} USDC/tx, "
                  f"{agent_block['daily_cap_usdc']} USDC/day, "
                  f"spent today: {agent_block['spent_today_usdc']} USDC")
            if MERCHANT not in limits["allowlist"]:
                print("ABORT: merchant is not on the allowlist.")
                return 1

            print(f"\n3. pay {AMOUNT_USDC} USDC -> merchant {MERCHANT} (agent key signs)")
            result = json.loads(_tool_text(await session.call_tool(
                "pay", {"recipient": MERCHANT, "amount_usdc": AMOUNT_USDC})))
            print(json.dumps(result, indent=2))
            if not result.get("ok"):
                print(f"ABORT: pay was blocked ('{result.get('reason')}'): "
                      f"{result.get('error')}")
                return 1
            if result.get("mode") != "agent" or result.get("agent") != AGENT:
                print("ABORT: pay did not go through agent mode.")
                return 1

            tx_hash, ledger = result["tx_hash"], result["ledger"]
            print(f"\n4. verify on Horizon: tx {tx_hash} ledger {ledger}")
            from stellar_sdk import Server
            tx = Server(guard_data.HORIZON_URL).transactions().transaction(tx_hash).call()
            print(f"   source_account: {tx['source_account']}")
            print(f"   successful: {tx['successful']}")
            if tx["source_account"] != AGENT:
                print("ABORT: tx source is not the agent address — "
                      "the owner key must NOT have signed this pay.")
                return 1
            balances = json.loads(_tool_text(
                await session.call_tool("get_balance", {})))
            print(f"   vault balance after: {balances['vault_balance_usdc']} USDC")
            print(f"   merchant balance after: {balances['merchant_usdc']} USDC")

            state = guard_data.fetch_vault_state(VAULT9)
            agent_after = json.loads(_tool_text(
                await session.call_tool("get_limits", {}))).get("agent") or {}
            guard_data.append_entry({
                "phase": "vault-9-agent-keys", "kind": "good",
                "amount": 10_000_000, "amount_usdc": format_usdc(10_000_000),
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
                "note": ("MCP agent-mode pay via agent_connector (AGENT_IDENTITY="
                         "agent-demo, Vault #9): guard check -> limits check "
                         "(vault + agent caps) -> agent_pay $1 to the merchant, "
                         f"signed by the agent key {AGENT}; tx source verified "
                         "on Horizon. Agent spent today after: "
                         f"{agent_after.get('spent_today_usdc')} USDC of 5 USDC."),
            })
            print(f"\nDONE: agent pay {tx_hash} ledger {ledger}")
            print(f"explorer: {result['explorer_url']}")
            print(f"audit log: {guard_data.AUDIT_PATH}")
            return 0


if __name__ == "__main__":
    raise SystemExit(asyncio.run(main()))
