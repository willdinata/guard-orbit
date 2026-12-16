#!/usr/bin/env python3
"""Phase 3 testnet proof for the Guarded Agent Wallet (Stellar TESTNET).

Deploys a NEW vault with the Phase 3 code (fail-closed price guard), inits
it (per-tx cap 0.05 USDC, daily cap 0.10 USDC, expiry now + 365d), installs
the live guard (Reflector External SEP-40 + RedStone adapter), allowlists
the merchant, funds it with 1.0 testnet USDC from the owner, then proves:

  1. live oracle reads: Reflector lastprice(Other USDC) + RedStone
     read_price_data_for_feed("USDC"), with price, timestamp and age
  2. successful pay 0.01 USDC vault -> merchant with a good live price
     (tx hash + ledger)
  3. BLOCKED pay: set_guard_params(7200, 0) forces a deviation block
     (the two live feeds differ by ~2 bps > 0), proven by failed
     simulation + diagnostic `blocked:price` / `deviation` event, then
     parameters restored to (7200, 200)
  4. recovery: a second successful 0.01 USDC pay after the restore

Reverts are proven by the failed simulation (Soroban reverts are not
submitted as transactions, so there is no on-chain tx hash for a revert —
the simulation error + diagnostic `blocked:price` event is the replayable
proof). Secrets are derived in-memory from the CLI identity seed phrase
and are NEVER printed. Only public keys, contract IDs and tx hashes are.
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
HORIZON_URL = "https://horizon-testnet.stellar.org"
WASM_PATH = Path(__file__).resolve().parent.parent / "target" / "wasm32v1-none" / "release" / "guarded_wallet.wasm"
IDENTITY_PATH = Path.home() / ".config" / "stellar" / "identity" / "guarded-owner.toml"
USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"
OWNER = "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3"
MERCHANT = "GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX"
REFLECTOR_EXT = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63"
REDSTONE_ADAPTER = "CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3"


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
    print(f"  [{label}] diagnostic events (base64): {json.dumps(events, default=str)[:600]}")
    assert resp.error, f"{label}: expected a revert, simulation succeeded!"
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
            # Int128Parts { hi: i64, lo: u64 }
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
            u = entry.val.u256
            price_b = u.lo_lo.uint64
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

    print("0. live oracle probe (both feeds must be fresh enough for 7200s)")
    age_a, age_b = probe_live_feeds()
    assert age_a < 7200 and age_b < 7200, (
        f"a live feed is stale (reflector age {age_a}s, redstone age {age_b}s); "
        "wait for a fresh RedStone tick or loosen max_staleness first"
    )

    print("1. deploy new Phase 3 vault")
    wasm = WASM_PATH.read_bytes()
    wasm_id = ContractClient.upload_contract_wasm(
        wasm, signer.public_key, signer, server, Network.TESTNET_NETWORK_PASSPHRASE
    )
    print(f"  wasm id: {wasm_id.hex()}")
    vault_id = ContractClient.create_contract(
        wasm_id, signer.public_key, signer, server, None, None,
        Network.TESTNET_NETWORK_PASSPHRASE,
    )
    print(f"  VAULT #5 (Phase 3): {vault_id}")

    sac = ContractClient(USDC, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)
    vault = ContractClient(vault_id, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)

    print("2. balances before")
    print(f"  owner USDC: {balance_of(sac, OWNER, signer)}")
    print(f"  vault USDC: {balance_of(sac, vault_id, signer)}")
    print(f"  merchant USDC: {balance_of(sac, MERCHANT, signer)}")

    print("3. init (caps 500000 / 1000000, expiry now+365d)")
    expiry = int(time.time()) + 365 * 86400
    invoke(vault, "init", [scval.to_address(OWNER), scval.to_address(USDC),
                           scval.to_int128(500_000), scval.to_int128(1_000_000),
                           scval.to_uint64(expiry)], signer)
    print(f"  expiry: {expiry}")
    print("4. set_guard (Reflector EXT + RedStone adapter, defaults 7200s / 200bps)")
    invoke(vault, "set_guard", [scval.to_address(REFLECTOR_EXT),
                                scval.to_address(REDSTONE_ADAPTER)], signer)
    print(f"  guard config: {invoke(vault, 'get_guard', [], signer, read_only=True)}")
    print(f"  version: {invoke(vault, 'version', [], signer, read_only=True)}")
    print("5. add_recipient (merchant)")
    invoke(vault, "add_recipient", [scval.to_address(MERCHANT)], signer)

    print("6. fund vault: SAC transfer 1.0 USDC owner -> vault")
    invoke(sac, "transfer", [scval.to_address(OWNER), scval.to_address(vault_id),
                             scval.to_int128(10_000_000)], signer)

    print("7. SUCCESSFUL pay: 0.01 USDC vault -> merchant (good live price)")
    invoke(vault, "pay", [scval.to_address(MERCHANT), scval.to_int128(100_000)], signer)
    print(f"  vault spent today: {invoke(vault, 'get_spent_today', [], signer, read_only=True)}")

    print("8. BLOCKED pay proof: set max_deviation_bps=0 (live feeds differ ~2bps > 0)")
    invoke(vault, "set_guard_params", [scval.to_uint64(7200), scval.to_uint32(0)], signer)
    simulate_revert(server, signer, vault_id, "pay",
                    [scval.to_address(MERCHANT), scval.to_int128(100_000)],
                    "guard-deviation-block")
    print("  restore guard params to (7200, 200):")
    invoke(vault, "set_guard_params", [scval.to_uint64(7200), scval.to_uint32(200)], signer)

    print("9. RECOVERY pay: 0.01 USDC vault -> merchant after the restore")
    invoke(vault, "pay", [scval.to_address(MERCHANT), scval.to_int128(100_000)], signer)

    print("10. balances after (smallest units, 7 decimals)")
    print(f"  owner USDC: {balance_of(sac, OWNER, signer)}")
    print(f"  vault USDC: {balance_of(sac, vault_id, signer)}")
    print(f"  merchant USDC: {balance_of(sac, MERCHANT, signer)}")
    print(f"  vault spent today: {invoke(vault, 'get_spent_today', [], signer, read_only=True)}")
    print(f"\nVAULT #5: {vault_id}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
