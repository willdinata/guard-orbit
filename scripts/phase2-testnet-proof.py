#!/usr/bin/env python3
"""Phase 2 testnet proof for the Guarded Agent Wallet (Stellar TESTNET).

Deploys a NEW vault with the Phase 2 code, inits it (per-tx cap 0.05 USDC,
daily cap 0.10 USDC, expiry now + 365d), allowlists the merchant, funds it
with 1.0 testnet USDC from the owner, then proves:

  1. successful pay 0.01 USDC vault -> merchant (tx hash + ledger)
  2. over-per-tx-cap pay reverts (failed simulation + blocked:per_tx_cap event)
  3. wrong-recipient pay reverts (failed simulation + blocked:recipient event)
  4. cap-raise delay: set_caps raises per-tx cap, get_pending_caps shows the
     pending raise, a pay above the OLD cap still reverts; then the raise is
     cancelled by lowering the cap back
  5. expiry: set_expiry to a past timestamp, pay reverts with
     blocked:expired; set_expiry back to the future restores payments

Reverts are proven by the failed simulation (Soroban reverts are not
submitted as transactions, so there is no on-chain tx hash for a revert —
the simulation error + diagnostic `blocked:*` event is the replayable
proof; re-run this script or `scripts/diag-pay.py` against the vault to
replay). Secrets are derived in-memory from the CLI identity seed phrase
and are NEVER printed. Only public keys, contract IDs and tx hashes are.
"""
import base64
import json
import time
import tomllib
from pathlib import Path

from stellar_sdk import (
    Account,
    Keypair,
    Network,
    SorobanServer,
    TransactionBuilder,
    scval,
)
from stellar_sdk.contract import ContractClient

RPC_URL = "https://soroban-testnet.stellar.org"
WASM_PATH = Path(__file__).resolve().parent.parent / "target" / "wasm32v1-none" / "release" / "guarded_wallet.wasm"
IDENTITY_PATH = Path.home() / ".config" / "stellar" / "identity" / "guarded-owner.toml"
USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"
OWNER = "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3"
MERCHANT = "GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX"
STRANGER = "GD47UNMV4XGCK7AZ2Y6AXTADPUDKRRJCK62QJ5D3KIUAXXJSEOALIIDT"  # funder, NOT allowlisted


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


def invoke(client, fn, params, signer, read_only=False):
    assembled = client.invoke(fn, params, source=OWNER, signer=signer)
    if read_only:
        assembled.simulate()
        return assembled.result()
    result = assembled.sign_and_submit()
    print(f"  {fn}: tx {tx_hash_of(assembled)} -> {result}")
    return result


def balance_of(sac_client, addr, signer) -> int:
    r = sac_client.invoke("balance", [scval.to_address(addr)], source=OWNER, signer=signer)
    r.simulate()
    return r.result()


def simulate_revert(server, signer, contract_id, fn, params, label):
    """Simulate a call expected to revert; print the error + blocked event."""
    account = server.load_account(OWNER)
    tx = (
        TransactionBuilder(account, Network.TESTNET_NETWORK_PASSPHRASE, base_fee=100)
        .append_invoke_contract_function_op(contract_id, fn, params)
        .set_timeout(300)
        .build()
    )
    resp = server.simulate_transaction(tx)
    print(f"  [{label}] simulate error: {resp.error}")
    # Diagnostic events live on the top-level response (resp.events), not
    # on results — results is empty when the call reverts.
    events = resp.events or []
    for e in events:
        try:
            raw = base64.b64decode(e)
            for word in (b"blocked", b"expired", b"revoked", b"per_tx_cap",
                         b"recipient", b"daily_cap"):
                if word in raw:
                    print(f"  [{label}] diagnostic event contains: {word.decode()}")
                    break
        except Exception:
            pass
    print(f"  [{label}] diagnostic events (base64): {json.dumps(events, default=str)[:600]}")
    assert resp.error, f"{label}: expected a revert, simulation succeeded!"
    return resp.error


def main() -> int:
    signer = signer_from_identity()
    assert signer.public_key == OWNER
    server = SorobanServer(RPC_URL)
    print(f"rpc health: {server.get_health().status}")

    print("0. deploy new Phase 2 vault")
    wasm = WASM_PATH.read_bytes()
    wasm_id = ContractClient.upload_contract_wasm(
        wasm, signer.public_key, signer, server, Network.TESTNET_NETWORK_PASSPHRASE
    )
    print(f"  wasm id: {wasm_id.hex()}")
    vault_id = ContractClient.create_contract(
        wasm_id, signer.public_key, signer, server, None, None,
        Network.TESTNET_NETWORK_PASSPHRASE,
    )
    print(f"  VAULT #4 (Phase 2): {vault_id}")

    sac = ContractClient(USDC, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)
    vault = ContractClient(vault_id, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)

    print("1. balances before")
    print(f"  owner USDC: {balance_of(sac, OWNER, signer)}")
    print(f"  vault USDC: {balance_of(sac, vault_id, signer)}")
    print(f"  merchant USDC: {balance_of(sac, MERCHANT, signer)}")

    print("2. init (caps 500000 / 1000000, expiry now+365d)")
    expiry = int(time.time()) + 365 * 86400
    invoke(vault, "init", [scval.to_address(OWNER), scval.to_address(USDC),
                           scval.to_int128(500_000), scval.to_int128(1_000_000),
                           scval.to_uint64(expiry)], signer)
    print(f"  expiry: {expiry}")
    print("3. add_recipient (merchant)")
    invoke(vault, "add_recipient", [scval.to_address(MERCHANT)], signer)

    print("4. fund vault: SAC transfer 1.0 USDC owner -> vault")
    invoke(sac, "transfer", [scval.to_address(OWNER), scval.to_address(vault_id),
                             scval.to_int128(10_000_000)], signer)

    print("5. SUCCESSFUL pay: 0.01 USDC vault -> merchant")
    invoke(vault, "pay", [scval.to_address(MERCHANT), scval.to_int128(100_000)], signer)
    print(f"  vault spent today: {invoke(vault, 'get_spent_today', [], signer, read_only=True)}")

    print("6. REVERT proof: over per-tx cap (600000 > 500000)")
    simulate_revert(server, signer, vault_id, "pay",
                    [scval.to_address(MERCHANT), scval.to_int128(600_000)], "over-cap")

    print("7. REVERT proof: wrong recipient (stranger, not allowlisted)")
    simulate_revert(server, signer, vault_id, "pay",
                    [scval.to_address(STRANGER), scval.to_int128(100_000)], "wrong-recipient")

    print("8. CAP-RAISE DELAY proof: raise per-tx cap 500000 -> 800000")
    invoke(vault, "set_caps", [scval.to_int128(800_000), scval.to_int128(1_000_000)], signer)
    pending = invoke(vault, "get_pending_caps", [], signer, read_only=True)
    print(f"  pending caps: {pending}")
    print("  pay 600000 still reverts (old cap in force until effective_at):")
    simulate_revert(server, signer, vault_id, "pay",
                    [scval.to_address(MERCHANT), scval.to_int128(600_000)], "raise-not-yet-effective")
    print("  cancel the pending raise by lowering back to 500000 (immediate):")
    invoke(vault, "set_caps", [scval.to_int128(500_000), scval.to_int128(1_000_000)], signer)
    print(f"  pending caps after cancel: {invoke(vault, 'get_pending_caps', [], signer, read_only=True)}")

    print("9. EXPIRY proof: set_expiry to a past timestamp, pay reverts")
    invoke(vault, "set_expiry", [scval.to_uint64(1)], signer)
    simulate_revert(server, signer, vault_id, "pay",
                    [scval.to_address(MERCHANT), scval.to_int128(100_000)], "expired")
    print("  restore expiry to the future so the vault stays usable:")
    invoke(vault, "set_expiry", [scval.to_uint64(expiry)], signer)
    print(f"  config after restore: {invoke(vault, 'get_config', [], signer, read_only=True)}")

    print("10. balances after (smallest units, 7 decimals)")
    print(f"  owner USDC: {balance_of(sac, OWNER, signer)}")
    print(f"  vault USDC: {balance_of(sac, vault_id, signer)}")
    print(f"  merchant USDC: {balance_of(sac, MERCHANT, signer)}")
    print(f"  vault spent today: {invoke(vault, 'get_spent_today', [], signer, read_only=True)}")
    print(f"\nVAULT #4: {vault_id}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
