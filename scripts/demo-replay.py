#!/usr/bin/env python3
"""One-command demo replay for the Guarded Agent Wallet (Phase 7, testnet).

Reuses Vault #7 (per-feed guard, upscaled caps per-tx 5 / daily 20 USDC)
— it does NOT deploy a new vault. The vault ID comes from
scripts/guard_data.py (VAULT). Vault #5 stays untouched as the fallback
live demo vault; Vault #6 is superseded.

    /tmp/stellar-venv/bin/python scripts/demo-replay.py

Steps:
  0. Preflight: spent_today headroom for 2 x 0.01 USDC pays, vault balance,
     live oracle ages — each feed judged against ITS OWN bound (Reflector
     3600 s, RedStone 43200 s, final). If a feed is stale the good pay
     would correctly fail-closed, so the replay aborts with a clear
     message instead of changing guard params silently.
     Fund the vault from the owner only if its balance is short.
  1. Good pay 0.01 USDC vault -> merchant (tx hash + ledger).
  2. Blocked pay: set_guard_params(3600, 43200, 0), simulate the pay, show
     the PriceGuardBlocked #12 revert + blocked:price / deviation event.
     NO tx hash — a revert is never submitted.
  3. Restore set_guard_params(3600, 43200, 200).
  4. Recovery pay 0.01 USDC vault -> merchant (tx hash + ledger).
  5. Verify balances on Horizon; append all three attempts to data/audit.json.

Safe to re-run the next day: it checks spent_today / balances first and
aborts rather than exceeding the daily cap. Secrets are derived in-memory
from the CLI identity seed phrase and are NEVER printed.
"""
import base64
import json
import sys
import time
import tomllib
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import guard_data  # noqa: E402
from guard_data import (AUDIT_PATH, MERCHANT, OWNER, PAY_AMOUNT, REDSTONE_ADAPTER,
                        REFLECTOR_EXT, USDC, VAULT, format_usdc)

from stellar_sdk import (Keypair, Network, SorobanServer, TransactionBuilder,
                         scval)
from stellar_sdk.contract import ContractClient

RPC_URL = guard_data.RPC_URL
IDENTITY_PATH = Path.home() / ".config" / "stellar" / "identity" / "guarded-owner.toml"
NEEDED = 2 * PAY_AMOUNT  # two successful 0.01 USDC pays


def signer_from_identity() -> Keypair:
    with open(IDENTITY_PATH, "rb") as f:
        return Keypair.from_mnemonic_phrase(tomllib.load(f)["seed_phrase"])


def tx_hash_of(assembled) -> str:
    try:
        return assembled.built_transaction.hash().hex()
    except Exception:
        try:
            return assembled.built_transaction.transaction.hash().hex()
        except Exception:
            return "?"


def submit(client, fn, params, signer):
    assembled = client.invoke(fn, params, source=OWNER, signer=signer)
    result = assembled.sign_and_submit()
    tx_hash = tx_hash_of(assembled)
    ledger = guard_data.horizon_tx_ledger(tx_hash)
    print(f"  {fn}: tx {tx_hash} ledger {ledger} -> {result}")
    return tx_hash, ledger, result


def simulate_revert(server, signer, fn, params, label):
    account = server.load_account(OWNER)
    tx = (TransactionBuilder(account, Network.TESTNET_NETWORK_PASSPHRASE, base_fee=100)
          .append_invoke_contract_function_op(VAULT, fn, params)
          .set_timeout(300).build())
    resp = server.simulate_transaction(tx)
    print(f"  [{label}] simulate error: {resp.error}")
    reasons = []
    for e in (resp.events or []):
        try:
            raw = base64.b64decode(e)
            for word in (b"blocked", b"price", b"deviation", b"stale",
                         b"missing", b"expired", b"revoked", b"per_tx_cap",
                         b"recipient", b"daily_cap"):
                if word in raw and word.decode() not in reasons:
                    reasons.append(word.decode())
        except Exception:
            pass
    print(f"  [{label}] diagnostic event words: {reasons}")
    assert resp.error, f"{label}: expected a revert, simulation succeeded!"
    assert "12" in str(resp.error) or "Contract, #12" in str(resp.error), (
        f"{label}: expected PriceGuardBlocked #12, got {resp.error}")
    assert "deviation" in reasons, f"{label}: expected deviation event, got {reasons}"
    return str(resp.error), reasons


# Final per-feed bounds (Phase 7, measured 17 Dec 2026).
MAX_A = 3600    # Reflector bound (s)
MAX_B = 43200   # RedStone bound (s) — FINAL
MAX_DEV = 200   # 2%


def guard_snapshot(feed, max_a, max_b, max_dev):
    return {
        "max_staleness_a": max_a,
        "max_staleness_b": max_b,
        "max_deviation_bps": max_dev,
        "reflector_price_usd": feed.get("reflector_price_usd"),
        "reflector_age_s": feed.get("reflector_age_s"),
        "redstone_price_usd": feed.get("redstone_price_usd"),
        "redstone_age_s": feed.get("redstone_age_s"),
        "deviation_bps": feed.get("deviation_bps"),
    }


def main() -> int:
    signer = signer_from_identity()
    assert signer.public_key == OWNER, "identity mismatch"
    server = SorobanServer(RPC_URL)
    vault = ContractClient(VAULT, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)
    sac = ContractClient(USDC, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)
    print(f"rpc health: {server.get_health().status}")
    print(f"vault #7: {VAULT}")

    # --- 0. Preflight -----------------------------------------------------
    print("0. preflight")
    state = guard_data.fetch_vault_state()
    spent = state["spent_today"]
    headroom = state["daily_cap"] - spent
    print(f"  spent_today: {spent} ({format_usdc(spent)} USDC) / "
          f"daily cap {state['daily_cap']} -> headroom {headroom}")
    print(f"  vault balance: {state['balance']} ({format_usdc(state['balance'])} USDC)")
    if headroom < NEEDED:
        print(f"  ABORT: headroom {headroom} < {NEEDED} needed for 2 pays. "
              "Daily cap resets tomorrow — re-run then.")
        return 1
    if state["balance"] < NEEDED:
        owner_bal = guard_data._read(sac, "balance", [scval.to_address(OWNER)])
        print(f"  vault short; owner USDC balance: {owner_bal}")
        if owner_bal is None or owner_bal < NEEDED:
            print("  ABORT: owner cannot fund the vault. Get testnet USDC first.")
            return 1
        print(f"  funding vault: SAC transfer {format_usdc(NEEDED)} USDC owner -> vault")
        submit(sac, "transfer", [scval.to_address(OWNER), scval.to_address(VAULT),
                                 scval.to_int128(NEEDED)], signer)
    feed = guard_data.probe_feeds()
    guard = state["guard"]
    # Per-feed bounds (Phase 7); fall back to the old single-bound key only
    # for a pre-Phase-7 vault, which this replay no longer targets.
    max_a = guard.get("max_staleness_a", guard.get("max_staleness"))
    max_b = guard.get("max_staleness_b", guard.get("max_staleness"))
    max_dev = guard.get("max_deviation_bps")
    print(f"  Reflector: ${feed['reflector_price_usd']:.8f} age {feed['reflector_age_s']}s")
    print(f"  RedStone:  ${feed['redstone_price_usd']:.8f} age {feed['redstone_age_s']}s")
    print(f"  deviation: {feed['deviation_bps']} bps, guard ({max_a}, {max_b}, {max_dev})")
    verdict = guard_data.guard_would_block(feed, max_a, max_b, max_dev)
    if verdict is not None:
        print(f"  ABORT: live guard would block with reason '{verdict}' "
              f"(Reflector age {feed['reflector_age_s']}s, RedStone age "
              f"{feed['redstone_age_s']}s, bounds {max_a}/{max_b}s). "
              "The pay would correctly fail-closed. Wait for a fresh "
              "tick, or loosen the bound explicitly via "
              "set_guard_params and record it — this script never changes "
              "guard params silently.")
        return 1
    if (max_a, max_b, max_dev) != (MAX_A, MAX_B, MAX_DEV):
        print(f"  guard params are ({max_a}, {max_b}, {max_dev}), "
              f"restoring ({MAX_A}, {MAX_B}, {MAX_DEV}) first")
        submit(vault, "set_guard_params", [scval.to_uint64(MAX_A), scval.to_uint64(MAX_B),
                                           scval.to_uint32(MAX_DEV)], signer)
        max_a, max_b, max_dev = MAX_A, MAX_B, MAX_DEV

    # --- 1. Good pay ------------------------------------------------------
    print("1. GOOD pay: 0.01 USDC vault -> merchant")
    tx1, ledger1, _ = submit(vault, "pay",
                             [scval.to_address(MERCHANT), scval.to_int128(PAY_AMOUNT)], signer)
    snap = guard_snapshot(feed, max_a, max_b, max_dev)
    state = guard_data.fetch_vault_state()
    guard_data.append_entry({
        "phase": "phase-7", "kind": "good", "amount": PAY_AMOUNT,
        "amount_usdc": format_usdc(PAY_AMOUNT), "outcome": "success", "reason": None,
        "tx_hash": tx1, "ledger": ledger1, "guard": snap,
        "vault_balance_after": state["balance"],
        "spent_today_after": state["spent_today"],
        "note": "Phase 7 demo replay (Vault #7), good pay with a fresh live price.",
    }, AUDIT_PATH)

    # --- 2. Forced block --------------------------------------------------
    print("2. BLOCKED pay proof: set_guard_params(3600, 43200, 0)")
    submit(vault, "set_guard_params", [scval.to_uint64(MAX_A), scval.to_uint64(MAX_B),
                                       scval.to_uint32(0)], signer)
    err, reasons = simulate_revert(
        server, signer, "pay",
        [scval.to_address(MERCHANT), scval.to_int128(PAY_AMOUNT)],
        "guard-deviation-block")
    print("  (no tx hash: a revert is never submitted as a transaction)")
    guard_data.append_entry({
        "phase": "phase-7", "kind": "blocked", "amount": PAY_AMOUNT,
        "amount_usdc": format_usdc(PAY_AMOUNT), "outcome": "blocked",
        "reason": "deviation", "tx_hash": None, "ledger": None,
        "guard": guard_snapshot(feed, MAX_A, MAX_B, 0),
        "vault_balance_after": state["balance"],
        "spent_today_after": state["spent_today"],
        "note": ("Forced deviation block via set_guard_params(3600, 43200, 0); "
                 f"simulation error: {err}; diagnostic event words: {reasons}."),
    }, AUDIT_PATH)

    # --- 3. Restore -------------------------------------------------------
    print("3. restore set_guard_params(3600, 43200, 200)")
    submit(vault, "set_guard_params", [scval.to_uint64(MAX_A), scval.to_uint64(MAX_B),
                                       scval.to_uint32(MAX_DEV)], signer)

    # --- 4. Recovery pay --------------------------------------------------
    print("4. RECOVERY pay: 0.01 USDC vault -> merchant")
    feed2 = guard_data.probe_feeds()
    verdict2 = guard_data.guard_would_block(feed2, MAX_A, MAX_B, MAX_DEV)
    if verdict2 is not None:
        print(f"  ABORT before recovery pay: live guard would block "
              f"('{verdict2}'). Guard params are restored to "
              f"({MAX_A}, {MAX_B}, {MAX_DEV}); "
              "re-run the replay when the feeds are fresh.")
        return 1
    tx2, ledger2, _ = submit(vault, "pay",
                             [scval.to_address(MERCHANT), scval.to_int128(PAY_AMOUNT)], signer)
    state = guard_data.fetch_vault_state()

    guard_data.append_entry({
        "phase": "phase-7", "kind": "recovery", "amount": PAY_AMOUNT,
        "amount_usdc": format_usdc(PAY_AMOUNT), "outcome": "success", "reason": None,
        "tx_hash": tx2, "ledger": ledger2,
        "guard": guard_snapshot(feed2, MAX_A, MAX_B, MAX_DEV),
        "vault_balance_after": state["balance"],
        "spent_today_after": state["spent_today"],
        "note": "Phase 7 demo replay (Vault #7), recovery pay after the guard restore.",
    }, AUDIT_PATH)

    # --- 5. Verify on Horizon ---------------------------------------------
    print("5. verify balances on Horizon")
    print(f"  owner USDC:    {guard_data.horizon_usdc_balance(OWNER)}")
    print(f"  merchant USDC: {guard_data.horizon_usdc_balance(MERCHANT)}")
    print(f"  vault USDC:    {format_usdc(state['balance'])} "
          f"(spent_today {state['spent_today']})")
    print(f"\nGOOD pay:     {tx1} ledger {ledger1}")
    print(f"BLOCKED pay:  revert #12 + blocked:price/deviation (no tx hash)")
    print(f"RECOVERY pay: {tx2} ledger {ledger2}")
    print(f"audit log:    {AUDIT_PATH}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
