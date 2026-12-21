#!/usr/bin/env python3
"""Core vault operations for the Guarded Agent Wallet agent connector.

Everything here talks to the REAL Vault #7 on Stellar TESTNET — no mocks,
no fake results. The patterns (signing from the local Stellar CLI identity,
Soroban RPC via stellar-sdk, guard preflight) are reused from
``scripts/testnet-invoke.py`` and ``scripts/demo-replay.py``.

Safety, always on:
- Testnet only. No mainnet, no real funds.
- The owner's secret is derived in-memory from the CLI identity seed
  phrase (``~/.config/stellar/identity/guarded-owner.toml``) and is NEVER
  printed or logged. Only public keys, contract IDs and tx hashes are
  returned.
- ``pay`` runs the same preflight the demo replay runs: allowlist, caps,
  daily headroom, live guard verdict, then an explicit simulation. If the
  simulation reverts, nothing is broadcast.
- Demo pays are 0.01 USDC (100,000 smallest units) unless the caller
  explicitly asks for a different amount within the per-tx cap.

Agent mode (Phase 4, per-agent session keys): set ``AGENT_IDENTITY`` to
an identity stem (e.g. ``agent-demo``) and ``GUARDED_VAULT_ID`` to the
vault the agent may spend from (default: Vault #7). The server then
signs with the AGENT's key and ``pay`` calls the vault's ``agent_pay``
— the agent's own caps, daily cap and expiry are enforced on top of
the vault's. The owner key is never loaded in agent mode. See
``docs/AGENT_KEYS.md``.
"""
import base64
import os
import sys
import time
import tomllib
from decimal import Decimal, InvalidOperation
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "scripts"))

import guard_data  # noqa: E402
from guard_data import (MERCHANT, OWNER, USDC, VAULT, format_usdc,  # noqa: E402
                        guard_would_block, per_feed_status, probe_feeds)

from stellar_sdk import (Keypair, Network, SorobanServer, TransactionBuilder,  # noqa: E402
                         scval)
from stellar_sdk.contract import ContractClient  # noqa: E402

RPC_URL = guard_data.RPC_URL
IDENTITY_DIR = Path.home() / ".config" / "stellar" / "identity"
# Target vault: env override, else Vault #7 (the original demo vault).
VAULT_ID = os.environ.get("GUARDED_VAULT_ID") or VAULT
# Agent mode: env override naming an identity stem, e.g. "agent-demo".
# When set, pay() signs with that agent's key and calls agent_pay.
AGENT_IDENTITY = os.environ.get("AGENT_IDENTITY")
USDC_DECIMALS = 7

# Final per-feed guard bounds (Phase 7, measured 17 Dec 2026).
MAX_A = 3600    # Reflector bound (s)
MAX_B = 43200   # RedStone bound (s) — FINAL
MAX_DEV = 200   # 2%


class VaultError(Exception):
    """A vault operation was blocked or failed. ``reason`` is a short symbol
    (e.g. 'stale', 'per_tx_cap', 'recipient', 'daily_cap', 'revert')."""

    def __init__(self, reason: str, message: str):
        super().__init__(message)
        self.reason = reason
        self.message = message


def signer_from_identity(stem: str | None = None) -> Keypair:
    """Keypair from a local Stellar CLI identity. Never printed.

    ``stem`` is the identity file stem (``guarded-owner`` by default);
    in agent mode pass ``AGENT_IDENTITY`` (e.g. ``agent-demo``)."""
    path = IDENTITY_DIR / f"{stem or 'guarded-owner'}.toml"
    with open(path, "rb") as f:
        identity = tomllib.load(f)
    return Keypair.from_mnemonic_phrase(identity["seed_phrase"])


def get_agent_state(agent: str, vault_id: str | None = None) -> dict | None:
    """Read a vault's agent key + spent-today for ``agent`` (Phase 4).

    Returns None when the address was never granted a key. The key dict
    is the contract's AgentKey (allowed / per_tx_cap / daily_cap /
    expiry); ``spent_today_units`` is the agent's own daily spend.
    ``get_agent`` returns Option<AgentKey>: stellar-sdk unwraps Some to
    the struct (decode_scval gives a dict) and None decodes to the
    void placeholder string — so a dict means granted, anything else
    means never granted.
    """
    client = ContractClient(vault_id or VAULT_ID, RPC_URL,
                            Network.TESTNET_NETWORK_PASSPHRASE)
    raw = guard_data._read(client, "get_agent", [scval.to_address(agent)])
    key = raw if isinstance(raw, dict) else None
    spent = guard_data._read(client, "get_agent_spent_today",
                             [scval.to_address(agent)])
    return {"agent": agent, "key": key, "spent_today_units": spent,
            "spent_today_usdc": format_usdc(spent) if spent is not None else None}


def parse_amount_usdc(value) -> int:
    """Parse a USDC amount ('0.01', 0.01, 100000) into smallest units.

    Strings/numbers are treated as USDC; an int > 10_000_000 is treated as
    already being smallest units (defensive only — callers should pass USDC).
    Raises ValueError on anything unparseable, non-positive, or with more
    than 7 decimal places.
    """
    if isinstance(value, int) and not isinstance(value, bool):
        if value > 10_000_000:
            units = value
        else:
            units = value * 10 ** USDC_DECIMALS
        if units <= 0:
            raise ValueError("amount must be positive")
        return units
    try:
        dec = Decimal(str(value))
    except (InvalidOperation, ValueError):
        raise ValueError(f"unparseable amount: {value!r}")
    if dec <= 0:
        raise ValueError("amount must be positive")
    if -dec.as_tuple().exponent > USDC_DECIMALS:
        raise ValueError("amount has more than 7 decimal places")
    return int(dec * 10 ** USDC_DECIMALS)


def _tx_hash_of(assembled) -> str:
    try:
        return assembled.built_transaction.hash().hex()
    except Exception:
        try:
            return assembled.built_transaction.transaction.hash().hex()
        except Exception:
            return "?"


def _guard_params(state: dict):
    """(max_a, max_b, max_dev, min_price, max_price) from a vault state
    dict, or (None, ...) if the guard is not installed — an unconfigured
    vault blocks every pay. min_price / max_price are None on old vaults
    (<= 0.4.0) that have no absolute band."""
    guard = state.get("guard") or {}
    return (guard.get("max_staleness_a", guard.get("max_staleness")),
            guard.get("max_staleness_b", guard.get("max_staleness")),
            guard.get("max_deviation_bps"),
            guard.get("min_price"),
            guard.get("max_price"))


def get_balance() -> dict:
    """Live vault / owner / merchant USDC balances (testnet)."""
    state = guard_data.fetch_vault_state(VAULT_ID)
    return {
        "network": "testnet",
        "vault": VAULT_ID,
        "vault_balance_units": state["balance"],
        "vault_balance_usdc": format_usdc(state["balance"]),
        "spent_today_units": state["spent_today"],
        "spent_today_usdc": format_usdc(state["spent_today"]),
        "daily_cap_units": state["daily_cap"],
        "daily_cap_usdc": format_usdc(state["daily_cap"]),
        "owner_usdc": guard_data.horizon_usdc_balance(OWNER),
        "merchant_usdc": guard_data.horizon_usdc_balance(MERCHANT),
    }


def get_guard_status() -> dict:
    """Live oracle prices/ages/deviation + guard config + verdict.

    ``verdict`` is None when a pay would clear the guard, else a reason
    symbol ('missing' / 'nonpositive' / 'stale' / 'deviation' /
    'out_of_band' / 'unconfigured'). A blocked verdict means the vault
    would fail-closed.
    """
    state = guard_data.fetch_vault_state(VAULT_ID)
    feed = probe_feeds()
    max_a, max_b, max_dev, min_price, max_price = _guard_params(state)
    if max_a is None or max_b is None or max_dev is None:
        verdict, status = "unconfigured", None
    else:
        verdict = guard_would_block(feed, max_a, max_b, max_dev,
                                    min_price, max_price)
        status = per_feed_status(feed, max_a, max_b)
    return {
        "network": "testnet",
        "vault": VAULT_ID,
        "verdict": verdict,
        "reflector_price_usd": feed.get("reflector_price_usd"),
        "reflector_age_s": feed.get("reflector_age_s"),
        "redstone_price_usd": feed.get("redstone_price_usd"),
        "redstone_age_s": feed.get("redstone_age_s"),
        "deviation_bps": feed.get("deviation_bps"),
        "guard_params": {"max_staleness_a": max_a,
                         "max_staleness_b": max_b,
                         "max_deviation_bps": max_dev,
                         "min_price": min_price,
                         "max_price": max_price},
        "feed_status": status,
    }


def get_limits() -> dict:
    """Live caps, spent_today, headroom, allowlist, expiry, revoke state.

    In agent mode (AGENT_IDENTITY set) an ``agent`` block is added with
    the agent's own caps, spent_today, expiry and allowed flag — read
    live from the vault's agent registry.
    """
    state = guard_data.fetch_vault_state(VAULT_ID)
    max_a, max_b, max_dev, min_price, max_price = _guard_params(state)
    out = {
        "network": "testnet",
        "vault": VAULT_ID,
        "owner": state["owner"],
        "per_tx_cap_units": state["per_tx_cap"],
        "per_tx_cap_usdc": format_usdc(state["per_tx_cap"]),
        "daily_cap_units": state["daily_cap"],
        "daily_cap_usdc": format_usdc(state["daily_cap"]),
        "spent_today_units": state["spent_today"],
        "spent_today_usdc": format_usdc(state["spent_today"]),
        "headroom_units": state["daily_cap"] - state["spent_today"],
        "headroom_usdc": format_usdc(state["daily_cap"] - state["spent_today"]),
        "allowlist": state["allowlist"],
        "expiry": state["expiry"],
        "revoked": state["revoked"],
        "pending_caps": guard_data._read(
            ContractClient(VAULT_ID, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE),
            "get_pending_caps"),
        "guard_params": {"max_staleness_a": max_a,
                         "max_staleness_b": max_b,
                         "max_deviation_bps": max_dev,
                         "min_price": min_price,
                         "max_price": max_price},
    }
    if AGENT_IDENTITY:
        agent_addr = signer_from_identity(AGENT_IDENTITY).public_key
        agent_state = get_agent_state(agent_addr)
        key = (agent_state or {}).get("key") or {}
        out["mode"] = "agent"
        out["agent"] = {
            "address": agent_addr,
            "allowed": key.get("allowed"),
            "per_tx_cap_units": key.get("per_tx_cap"),
            "per_tx_cap_usdc": format_usdc(key["per_tx_cap"]) if key.get("per_tx_cap") is not None else None,
            "daily_cap_units": key.get("daily_cap"),
            "daily_cap_usdc": format_usdc(key["daily_cap"]) if key.get("daily_cap") is not None else None,
            "spent_today_units": agent_state["spent_today_units"] if agent_state else None,
            "spent_today_usdc": agent_state["spent_today_usdc"] if agent_state else None,
            "expiry": key.get("expiry"),
        }
    else:
        out["mode"] = "owner"
    return out


def validate_pay(state: dict, feed: dict, recipient: str, amount_units: int,
                 agent: dict | None = None) -> None:
    """Pure preflight checks for a pay. Raises VaultError on the first
    failed check. This is the same order the contract enforces: guard
    first, then policy — a blocked pay never reaches the chain.

    ``agent`` is the agent state from get_agent_state() (Phase 4). When
    present, the agent's own per-tx cap is checked after the allowlist
    and before the vault's per-tx cap, and the agent's daily cap before
    the vault's daily cap — exactly the contract's check order.
    """
    if state.get("revoked"):
        raise VaultError("revoked", "vault is revoked")
    expiry = state.get("expiry") or 0
    if expiry and int(time.time()) > expiry:
        raise VaultError("expired", "vault is expired")
    max_a, max_b, max_dev, min_price, max_price = _guard_params(state)
    if max_a is None or max_b is None or max_dev is None:
        raise VaultError("unconfigured", "price guard is not configured; pay is blocked")
    verdict = guard_would_block(feed, max_a, max_b, max_dev,
                                min_price, max_price)
    if verdict is not None:
        raise VaultError(verdict, f"price guard would block this pay: {verdict}")
    if recipient not in (state.get("allowlist") or []):
        raise VaultError("recipient", f"recipient {recipient} is not on the allowlist")
    if agent is not None:
        key = agent.get("key") or {}
        if not key.get("allowed"):
            raise VaultError(
                "agent_not_authorized",
                f"agent {agent.get('agent')} has no allowed session key on this vault")
        agent_expiry = key.get("expiry") or 0
        if agent_expiry and int(time.time()) > agent_expiry:
            raise VaultError("agent_expired", "the agent's session key has expired")
        if amount_units > key["per_tx_cap"]:
            raise VaultError(
                "agent_per_tx_cap",
                f"amount {format_usdc(amount_units)} USDC exceeds the agent's "
                f"per-tx cap {format_usdc(key['per_tx_cap'])} USDC")
    if amount_units > state["per_tx_cap"]:
        raise VaultError(
            "per_tx_cap",
            f"amount {format_usdc(amount_units)} USDC exceeds per-tx cap "
            f"{format_usdc(state['per_tx_cap'])} USDC")
    if agent is not None:
        key = agent["key"]
        if agent["spent_today_units"] + amount_units > key["daily_cap"]:
            raise VaultError(
                "agent_daily_cap",
                f"amount {format_usdc(amount_units)} USDC would exceed the agent's "
                f"daily cap ({format_usdc(agent['spent_today_units'])} spent of "
                f"{format_usdc(key['daily_cap'])} USDC)")
    if state["spent_today"] + amount_units > state["daily_cap"]:
        raise VaultError(
            "daily_cap",
            f"amount {format_usdc(amount_units)} USDC would exceed the daily cap "
            f"({format_usdc(state['spent_today'])} spent of "
            f"{format_usdc(state['daily_cap'])} USDC)")
    if amount_units > state["balance"]:
        raise VaultError(
            "insufficient_balance",
            f"vault holds {format_usdc(state['balance'])} USDC, less than "
            f"{format_usdc(amount_units)} USDC")


def _simulate_pay(server, signer, source: str, recipient: str, amount_units: int,
                  fn: str = "pay", params: list | None = None) -> None:
    """Explicit simulation of the pay. Raises VaultError('revert', ...) if
    the simulation errors — nothing is broadcast in that case.

    Agent mode: fn="agent_pay", params=[agent, recipient, amount],
    source=the agent address. Owner mode: fn="pay", source=OWNER.
    """
    account = server.load_account(source)
    if params is None:
        params = [scval.to_address(recipient), scval.to_int128(amount_units)]
    tx = (TransactionBuilder(account, Network.TESTNET_NETWORK_PASSPHRASE, base_fee=100)
          .append_invoke_contract_function_op(VAULT_ID, fn, params)
          .set_timeout(300).build())
    resp = server.simulate_transaction(tx)
    if getattr(resp, "error", None):
        reasons = []
        for e in (resp.events or []):
            try:
                raw = base64.b64decode(e)
                for word in (b"blocked", b"price", b"deviation", b"stale",
                             b"missing", b"expired", b"revoked", b"per_tx_cap",
                             b"recipient", b"daily_cap", b"agent_not_authorized",
                             b"agent_expired", b"agent_per_tx_cap",
                             b"agent_daily_cap"):
                    if word in raw and word.decode() not in reasons:
                        reasons.append(word.decode())
            except Exception:
                pass
        raise VaultError(
            "revert",
            f"simulation reverted: {resp.error} (diagnostic events: {reasons})")


def pay(recipient: str, amount_usdc, _state=None, _feed=None, _agent=None) -> dict:
    """Pay ``amount_usdc`` USDC from the vault to ``recipient`` on testnet.

    Owner mode (default): signs with the owner's key, calls ``pay`` on
    Vault #7 (or GUARDED_VAULT_ID). Agent mode (AGENT_IDENTITY set):
    signs with the agent's key, calls ``agent_pay`` on GUARDED_VAULT_ID
    (default Vault #7) — the agent's own caps/expiry are enforced on
    top of the vault's. The owner key is never loaded in agent mode.

    Preflight (guard + policy) -> explicit simulation -> broadcast.
    Returns the tx hash + ledger + balances. Raises VaultError if blocked.
    ``_state``/``_feed``/``_agent`` are test hooks; live callers leave
    them as None.
    """
    amount_units = parse_amount_usdc(amount_usdc)
    if AGENT_IDENTITY:
        signer = signer_from_identity(AGENT_IDENTITY)
        source = signer.public_key
        agent_state = _agent if _agent is not None else get_agent_state(source)
        fn = "agent_pay"
        params = [scval.to_address(source), scval.to_address(recipient),
                  scval.to_int128(amount_units)]
    else:
        signer = signer_from_identity()
        assert signer.public_key == OWNER, "identity mismatch"
        source = OWNER
        agent_state = None
        fn = "pay"
        params = [scval.to_address(recipient), scval.to_int128(amount_units)]
    state = _state if _state is not None else guard_data.fetch_vault_state(VAULT_ID)
    feed = _feed if _feed is not None else probe_feeds()
    validate_pay(state, feed, recipient, amount_units, agent=agent_state)
    server = SorobanServer(RPC_URL)
    _simulate_pay(server, signer, source, recipient, amount_units, fn, params)
    vault = ContractClient(VAULT_ID, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)
    assembled = vault.invoke(fn, params, source=source, signer=signer)
    result = assembled.sign_and_submit()
    tx_hash = _tx_hash_of(assembled)
    ledger = guard_data.horizon_tx_ledger(tx_hash)
    after = guard_data.fetch_vault_state(VAULT_ID)
    out = {
        "network": "testnet",
        "mode": "agent" if AGENT_IDENTITY else "owner",
        "vault": VAULT_ID,
        "recipient": recipient,
        "amount_units": amount_units,
        "amount_usdc": format_usdc(amount_units),
        "tx_hash": tx_hash,
        "ledger": ledger,
        "result": str(result),
        "vault_balance_after_usdc": format_usdc(after["balance"]),
        "spent_today_after_usdc": format_usdc(after["spent_today"]),
        "explorer_url": f"https://stellar.expert/explorer/testnet/tx/{tx_hash}",
    }
    if AGENT_IDENTITY:
        out["agent"] = source
        agent_after = get_agent_state(source)
        out["agent_spent_today_after_usdc"] = agent_after["spent_today_usdc"]
    return out
