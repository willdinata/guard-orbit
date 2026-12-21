#!/usr/bin/env python3
"""Unit tests for the Guarded Agent Wallet agent connector.

Run with the repo venv:
    ~/workspace/.stellar-venv/bin/python -m unittest agent_connector.test_agent_connector -v

Live chain calls are never made here: pay validation is tested with
fabricated state/feed dicts, and the MCP server is smoke-tested over
stdio only as far as tools/list (no tool call, so no network). The real
live proof is agent_connector/demo_agent.py.
"""
import json
import subprocess
import sys
import unittest
from pathlib import Path

ROOT = Path(__file__).resolve().parent
sys.path.insert(0, str(ROOT))
sys.path.insert(0, str(ROOT.parent / "scripts"))

import vault  # noqa: E402
from vault import VaultError, parse_amount_usdc, validate_pay  # noqa: E402

OWNER = "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3"
MERCHANT = "GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX"
OTHER = "GAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAWHF"


def _state(**over):
    state = {
        "revoked": False,
        "expiry": 0,
        "guard": {"max_staleness_a": 3600, "max_staleness_b": 43200,
                  "max_deviation_bps": 200},
        "allowlist": [MERCHANT],
        "per_tx_cap": 50_000_000,
        "daily_cap": 200_000_000,
        "spent_today": 100_300_000,
        "balance": 899_700_000,
    }
    state.update(over)
    return state


def _feed(**over):
    feed = {
        "reflector_price": 99991286000000,
        "reflector_price_8dec": 99991286,
        "reflector_age_s": 100,
        "redstone_price": 99983475,
        "redstone_age_s": 5000,
        "deviation_bps": 0,
    }
    feed.update(over)
    return feed


class TestParseAmount(unittest.TestCase):
    def test_usdc_string(self):
        self.assertEqual(parse_amount_usdc("0.01"), 100_000)
        self.assertEqual(parse_amount_usdc("5"), 50_000_000)

    def test_usdc_number(self):
        self.assertEqual(parse_amount_usdc(0.01), 100_000)

    def test_smallest_units_int(self):
        self.assertEqual(parse_amount_usdc(100_000_000), 100_000_000)

    def test_rejects(self):
        for bad in ("0", "-1", "abc", "", "0.00000001", None, 0):
            with self.assertRaises(ValueError, msg=repr(bad)):
                parse_amount_usdc(bad)


class TestValidatePay(unittest.TestCase):
    def test_happy_path(self):
        validate_pay(_state(), _feed(), MERCHANT, 100_000)

    def test_stale_redstone_blocks(self):
        with self.assertRaises(VaultError) as cm:
            validate_pay(_state(), _feed(redstone_age_s=50_000), MERCHANT, 100_000)
        self.assertEqual(cm.exception.reason, "stale")

    def test_missing_price_blocks(self):
        with self.assertRaises(VaultError) as cm:
            validate_pay(_state(), _feed(redstone_price=None), MERCHANT, 100_000)
        self.assertEqual(cm.exception.reason, "missing")

    def test_wrong_recipient_blocks(self):
        with self.assertRaises(VaultError) as cm:
            validate_pay(_state(), _feed(), OTHER, 100_000)
        self.assertEqual(cm.exception.reason, "recipient")

    def test_over_per_tx_cap_blocks(self):
        with self.assertRaises(VaultError) as cm:
            validate_pay(_state(), _feed(), MERCHANT, 60_000_000)
        self.assertEqual(cm.exception.reason, "per_tx_cap")

    def test_over_daily_cap_blocks(self):
        with self.assertRaises(VaultError) as cm:
            validate_pay(_state(spent_today=199_950_000), _feed(), MERCHANT, 100_000)
        self.assertEqual(cm.exception.reason, "daily_cap")

    def test_revoked_blocks(self):
        with self.assertRaises(VaultError) as cm:
            validate_pay(_state(revoked=True), _feed(), MERCHANT, 100_000)
        self.assertEqual(cm.exception.reason, "revoked")

    def test_unconfigured_guard_blocks(self):
        with self.assertRaises(VaultError) as cm:
            validate_pay(_state(guard={}), _feed(), MERCHANT, 100_000)
        self.assertEqual(cm.exception.reason, "unconfigured")

    def test_pay_blocked_before_any_network(self):
        # pay() with fabricated state/feed must fail validation without
        # touching the network (signer load is local-only).
        with self.assertRaises(VaultError) as cm:
            vault.pay(OTHER, "0.01",
                      _state=_state(), _feed=_feed())
        self.assertEqual(cm.exception.reason, "recipient")


class TestMcpServerStdio(unittest.TestCase):
    """Smoke-test the MCP server over stdio: initialize + tools/list only.
    No tool is called, so no network and no signing happens."""

    def test_lists_four_tools(self):
        proc = subprocess.Popen(
            [sys.executable, str(ROOT / "server.py")],
            stdin=subprocess.PIPE, stdout=subprocess.PIPE,
            stderr=subprocess.PIPE, text=True, bufsize=1)
        try:
            def send(obj):
                proc.stdin.write(json.dumps(obj) + "\n")
                proc.stdin.flush()

            def recv():
                line = proc.stdout.readline()
                self.assertTrue(line, "server closed stdout")
                return json.loads(line)

            send({"jsonrpc": "2.0", "id": 1, "method": "initialize",
                  "params": {"protocolVersion": "2024-11-05",
                             "capabilities": {},
                             "clientInfo": {"name": "test", "version": "0"}}})
            init = recv()
            self.assertIn("result", init)
            send({"jsonrpc": "2.0", "method": "notifications/initialized"})
            send({"jsonrpc": "2.0", "id": 2, "method": "tools/list",
                  "params": {}})
            listed = recv()
            names = sorted(t["name"] for t in listed["result"]["tools"])
            self.assertEqual(names, ["get_balance", "get_guard_status",
                                     "get_limits", "pay"])
        finally:
            try:
                proc.stdin.close()
            except Exception:
                pass
            proc.wait(timeout=10)


if __name__ == "__main__":
    unittest.main()


# --- Phase 4: agent-mode validate_pay ---

AGENT = "GDEK7EG6PW5HJM2CKOE7TDP4B25274CFIUW44HEKF5KQ3BI3ZX6JYZXH"


def _agent(**over):
    agent = {
        "agent": AGENT,
        "key": {"allowed": True, "per_tx_cap": 10_000_000,
                "daily_cap": 50_000_000, "expiry": 0},
        "spent_today_units": 10_000_000,
        "spent_today_usdc": "1.0000000",
    }
    agent.update(over)
    return agent


class TestValidatePayAgentMode(unittest.TestCase):
    """validate_pay with agent=... (Phase 4). No network: pure checks."""

    def test_agent_happy_path(self):
        validate_pay(_state(), _feed(), MERCHANT, 100_000, agent=_agent())

    def test_agent_over_per_tx_cap_blocks(self):
        # 20 USDC is under the vault per-tx cap (5 USDC? no — 20 > 5).
        # Use 2 USDC: under the vault cap (5) but over the agent cap (1).
        with self.assertRaises(VaultError) as cm:
            validate_pay(_state(), _feed(), MERCHANT, 20_000_000, agent=_agent())
        self.assertEqual(cm.exception.reason, "agent_per_tx_cap")

    def test_agent_over_daily_cap_blocks(self):
        # Agent with per-tx 5 USDC / daily 5 USDC, already spent 4.5:
        # a 1 USDC pay fits the per-tx cap and the vault, but not the
        # agent's daily cap.
        agent = _agent(key={"allowed": True, "per_tx_cap": 50_000_000,
                            "daily_cap": 50_000_000, "expiry": 0},
                       spent_today_units=45_000_000,
                       spent_today_usdc="4.5000000")
        with self.assertRaises(VaultError) as cm:
            validate_pay(_state(), _feed(), MERCHANT, 10_000_000, agent=agent)
        self.assertEqual(cm.exception.reason, "agent_daily_cap")

    def test_agent_not_allowed_blocks(self):
        with self.assertRaises(VaultError) as cm:
            validate_pay(_state(), _feed(), MERCHANT, 100_000,
                         agent=_agent(key={"allowed": False, "per_tx_cap": 10_000_000,
                                           "daily_cap": 50_000_000, "expiry": 0}))
        self.assertEqual(cm.exception.reason, "agent_not_authorized")

    def test_agent_never_granted_blocks(self):
        with self.assertRaises(VaultError) as cm:
            validate_pay(_state(), _feed(), MERCHANT, 100_000,
                         agent=_agent(key=None))
        self.assertEqual(cm.exception.reason, "agent_not_authorized")

    def test_agent_expired_blocks(self):
        with self.assertRaises(VaultError) as cm:
            validate_pay(_state(), _feed(), MERCHANT, 100_000,
                         agent=_agent(key={"allowed": True, "per_tx_cap": 10_000_000,
                                           "daily_cap": 50_000_000, "expiry": 1}))
        self.assertEqual(cm.exception.reason, "agent_expired")

    def test_agent_vault_daily_cap_still_binds(self):
        # Agent has headroom (1 of 5 spent) but the vault's daily cap is
        # full — the vault error (not the agent error) must surface.
        with self.assertRaises(VaultError) as cm:
            validate_pay(_state(spent_today=200_000_000), _feed(), MERCHANT,
                         100_000, agent=_agent())
        self.assertEqual(cm.exception.reason, "daily_cap")

    def test_agent_vault_per_tx_cap_still_binds(self):
        # 6 USDC is over the vault per-tx cap (5) — and the agent cap
        # (1) is checked FIRST, so the agent error surfaces here.
        with self.assertRaises(VaultError) as cm:
            validate_pay(_state(), _feed(), MERCHANT, 60_000_000, agent=_agent())
        self.assertEqual(cm.exception.reason, "agent_per_tx_cap")

    def test_owner_mode_ignores_agent_caps(self):
        # Without agent=..., the same 2 USDC pay passes the owner checks
        # (under the vault's 5 USDC per-tx cap).
        validate_pay(_state(), _feed(), MERCHANT, 20_000_000)
