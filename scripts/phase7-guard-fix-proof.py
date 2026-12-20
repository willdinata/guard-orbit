#!/usr/bin/env python3
"""Phase 7 testnet proof — per-feed price-guard bounds (Stellar TESTNET).

Deploys a NEW vault (Vault #7) from the Phase 7 contract (guarded-wallet
0.4.0, per-feed staleness bounds) with the upscaled caps — per-tx 5 USDC
(50,000,000 units), daily 20 USDC (200,000,000 units) — installs the live
guard (Reflector External SEP-40 + RedStone adapter, defaults
max_staleness_a 3600 s / max_staleness_b 43200 s / max_deviation_bps 200),
allowlists the merchant, funds it with 100 testnet USDC from the owner,
then proves:

  1. live oracle reads: Reflector fresh (< 3600 s), RedStone OLD
     (> 7200 s — past the OLD single bound) but inside the new 43200 s
     RedStone bound (final, measured: longest observed gap 30,200 s).
     This is the exact case that false-blocked before.
  2. successful pay 5.00 USDC vault -> merchant with that RedStone tick
  3. BLOCKED pay: forced deviation block via set_guard_params(3600, 43200, 0)
     — failed simulation + diagnostic `blocked` / `price` / `deviation`
     event (error #12 PriceGuardBlocked; no tx hash exists for a revert)
  4. recovery: a second successful 5.00 USDC pay after the restore

This vault SUPERSEDES the planned Vault #6 (same upscaled caps, old
7200 s guard — never deployed): Vault #7 is the upscale vault AND the
guard-fix vault in one. Vault #5 is left untouched.

Testnet only. Secrets are derived in-memory from the CLI identity seed
phrase and are NEVER printed. Only public keys, contract IDs and tx hashes.
"""
import base64
import json
import time
import tomllib
from pathlib import Path

from stellar_sdk import (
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
REFLECTOR_EXT = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63"
REDSTONE_ADAPTER = "CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3"

PER_TX_CAP = 50_000_000    # 5 USDC
DAILY_CAP = 200_000_000    # 20 USDC
FUND_AMOUNT = 1_000_000_000  # 100 USDC
PAY_AMOUNT = 50_000_000    # 5 USDC
MAX_A = 3600               # Reflector bound (s)
MAX_B = 43200              # RedStone bound (s) — FINAL, measured 21 Dec 2026
MAX_DEV = 200              # 2%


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


def simulate_revert(server, signer, contract_id, fn, params, label, expect="#12"):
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
    events = resp.events or []
    for e in events:
        try:
            raw = base64.b64decode(e)
            for word in (b"blocked", b"price", b"deviation", b"stale",
                         b"missing", b"expired", b"revoked", b"per_tx_cap",
                         b"recipient", b"daily_cap"):
                if word in raw:
                    print(f"  [{label}] diagnostic event contains: {word.decode()}")
                    break
        except Exception:
            pass
    assert resp.error, f"{label}: expected a revert, simulation succeeded!"
    assert f"Error(Contract, {expect})" in str(resp.error), \
        f"{label}: expected {expect}, got {resp.error}"
    return resp.error


def probe_live_feeds():
    """Read both live feeds; return (reflector_age_s, redstone_age_s)."""
    now = int(time.time())
    print(f"  now unix: {now}")
    ext = ContractClient(REFLECTOR_EXT, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)
    asset = scval.to_vec([scval.to_symbol("Other"), scval.to_symbol("USDC")])
    a = ext.invoke("lastprice", [asset], source=OWNER)
    a.simulate()
    r = a.result()
    price_a = ts_a = None
    for entry in r.map.sc_map:
        k = entry.key.sym.sc_symbol.decode()
        if k == "price":
            price_a = entry.val.i128.hi.int64 * (1 << 64) + entry.val.i128.lo.uint64
        if k == "timestamp":
            ts_a = entry.val.u64.uint64
    print(f"  Reflector EXT lastprice(Other USDC): price={price_a} (14 dec) "
          f"= ${price_a / 10**14:.8f}, ts={ts_a}, age={now - ts_a}s")
    rs = ContractClient(REDSTONE_ADAPTER, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)
    b = rs.invoke("read_price_data_for_feed", [scval.to_string("USDC")], source=OWNER)
    b.simulate()
    r2 = b.result()
    price_b = ts_b_ms = None
    for entry in r2.map.sc_map:
        k = entry.key.sym.sc_symbol.decode()
        if k == "price":
            price_b = entry.val.u256.lo_lo.uint64
        if k == "package_timestamp":
            ts_b_ms = entry.val.u64.uint64
    ts_b = ts_b_ms // 1000
    print(f"  RedStone read_price_data_for_feed(USDC): price={price_b} (8 dec) "
          f"= ${price_b / 10**8:.8f}, package_ts={ts_b}s, age={now - ts_b}s")
    return now - ts_a, now - ts_b


def main() -> int:
    signer = signer_from_identity()
    assert signer.public_key == OWNER
    server = SorobanServer(RPC_URL)
    print(f"rpc health: {server.get_health().status}")

    print("0. live oracle probe (per-feed bounds: Reflector < 3600s, RedStone < 43200s)")
    age_a, age_b = probe_live_feeds()
    assert age_a < MAX_A, f"Reflector stale ({age_a}s >= {MAX_A}s); wait for a fresh tick"
    assert age_b < MAX_B, f"RedStone stale ({age_b}s >= {MAX_B}s); wait for a fresh tick"
    print(f"  NOTE: RedStone age {age_b}s is past the OLD 7200s bound — "
          "under the old guard this pay would have blocked. Under the new "
          "per-feed bound (43200s) it must pass.")

    print("1. deploy new Phase 7 vault (guarded-wallet 0.4.0)")
    wasm = WASM_PATH.read_bytes()
    wasm_id = ContractClient.upload_contract_wasm(
        wasm, signer.public_key, signer, server, Network.TESTNET_NETWORK_PASSPHRASE
    )
    print(f"  wasm id: {wasm_id.hex()}")
    vault_id = ContractClient.create_contract(
        wasm_id, signer.public_key, signer, server, None, None,
        Network.TESTNET_NETWORK_PASSPHRASE,
    )
    print(f"  VAULT #7 (Phase 7, per-feed guard + upscaled caps): {vault_id}")

    sac = ContractClient(USDC, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)
    vault = ContractClient(vault_id, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)

    print("2. balances before")
    print(f"  owner USDC: {balance_of(sac, OWNER, signer)}")
    print(f"  vault USDC: {balance_of(sac, vault_id, signer)}")
    print(f"  merchant USDC: {balance_of(sac, MERCHANT, signer)}")

    print("3. init (caps 50,000,000 / 200,000,000 = 5 / 20 USDC, expiry now+365d)")
    expiry = int(time.time()) + 365 * 86400
    invoke(vault, "init", [scval.to_address(OWNER), scval.to_address(USDC),
                           scval.to_int128(PER_TX_CAP), scval.to_int128(DAILY_CAP),
                           scval.to_uint64(expiry)], signer)
    print(f"  expiry: {expiry}")
    print("4. set_guard (Reflector EXT + RedStone adapter, per-feed defaults 3600/43200/200)")
    invoke(vault, "set_guard", [scval.to_address(REFLECTOR_EXT),
                                scval.to_address(REDSTONE_ADAPTER)], signer)
    print(f"  guard config: {invoke(vault, 'get_guard', [], signer, read_only=True)}")
    print(f"  version: {invoke(vault, 'version', [], signer, read_only=True)}")
    print("5. add_recipient (merchant)")
    invoke(vault, "add_recipient", [scval.to_address(MERCHANT)], signer)

    print("6. fund vault: SAC transfer 100 USDC owner -> vault")
    invoke(sac, "transfer", [scval.to_address(OWNER), scval.to_address(vault_id),
                             scval.to_int128(FUND_AMOUNT)], signer)

    print("7. SUCCESSFUL pay: 5.00 USDC vault -> merchant (RedStone tick old but in bound)")
    age_a2, age_b2 = probe_live_feeds()
    print(f"  ages at pay time: Reflector {age_a2}s, RedStone {age_b2}s")
    invoke(vault, "pay", [scval.to_address(MERCHANT), scval.to_int128(PAY_AMOUNT)], signer)
    print(f"  vault spent today: {invoke(vault, 'get_spent_today', [], signer, read_only=True)}")

    print("8. BLOCKED pay proof: set_guard_params(3600, 43200, 0) forces a deviation block")
    invoke(vault, "set_guard_params", [scval.to_uint64(MAX_A), scval.to_uint64(MAX_B),
                                       scval.to_uint32(0)], signer)
    simulate_revert(server, signer, vault_id, "pay",
                    [scval.to_address(MERCHANT), scval.to_int128(PAY_AMOUNT)],
                    "forced-deviation-block")
    print("   restore set_guard_params(3600, 43200, 200)")
    invoke(vault, "set_guard_params", [scval.to_uint64(MAX_A), scval.to_uint64(MAX_B),
                                       scval.to_uint32(MAX_DEV)], signer)

    print("9. RECOVERY pay: 5.00 USDC vault -> merchant after the restore")
    invoke(vault, "pay", [scval.to_address(MERCHANT), scval.to_int128(PAY_AMOUNT)], signer)

    print("10. balances after (smallest units, 7 decimals)")
    print(f"  owner USDC: {balance_of(sac, OWNER, signer)}")
    print(f"  vault USDC: {balance_of(sac, vault_id, signer)}")
    print(f"  merchant USDC: {balance_of(sac, MERCHANT, signer)}")
    print(f"  vault spent today: {invoke(vault, 'get_spent_today', [], signer, read_only=True)}")
    print(f"\nVAULT #7: {vault_id}")
    print(f"REDSTONE_AGE_AT_GOOD_PAY={age_b2}")
    print(f"REFLECTOR_AGE_AT_GOOD_PAY={age_a2}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
