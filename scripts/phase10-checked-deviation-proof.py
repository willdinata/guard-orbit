#!/usr/bin/env python3
"""Phase 10 testnet proof — independent review fix #1 (Stellar TESTNET).

Deploys a NEW vault (Vault #10) from the fixed contract
(guarded-wallet 0.6.1 checked-deviation: the deviation check in lib.rs
now uses checked_add / checked_mul, so an absurd oracle price fails
closed with a clean PriceGuardBlocked instead of panicking) with the
upscaled caps — per-tx 5 USDC (50,000,000 units), daily 20 USDC
(200,000,000 units) — installs the live guard (Reflector External
SEP-40 + RedStone adapter, 3600/43200/200 + band $0.95-$1.05),
allowlists the merchant, funds it with 100 testnet USDC (DEX-swapped
from the owner's XLM first: the owner holds ~2 USDC), then proves:

  1. version() returns exactly "guarded-wallet 0.6.1 checked-deviation".
  2. GOOD pay $5 vault -> merchant (tx hash + ledger, Horizon-verified).
  3. BLOCKED pay: set_guard_params(3600, 43200, 0) forces a deviation
     block -> simulation reverts #12 PriceGuardBlocked + diagnostic
     `blocked` / `price` / `deviation` event (no tx hash, no USDC moved
     — balances checked before/after).
  4. RECOVERY pay $5 after restoring 3600/43200/200 (tx hash + ledger,
     Horizon-verified).

Vault #2 (Will's), #7, #8 and #9 are NOT touched. Vault #10 is owned
by guarded-owner, same as #7/#8/#9.

Testnet only. Secrets are derived in-memory from the CLI identity seed
phrase and are NEVER printed. Only public keys, contract IDs and tx hashes.
"""
import base64
import hashlib
import time
import tomllib
from pathlib import Path

from stellar_sdk import (
    Account,
    Asset,
    Keypair,
    Network,
    Server,
    SorobanServer,
    TransactionBuilder,
    scval,
)
from stellar_sdk.contract import AssembledTransaction, ContractClient
from stellar_sdk.xdr import SCValType

RPC_URL = "https://soroban-testnet.stellar.org"
HORIZON_URL = "https://horizon-testnet.stellar.org"
WASM_PATH = Path(__file__).resolve().parent.parent / "target" / "wasm32v1-none" / "release" / "guarded_wallet.wasm"
EXPECTED_WASM_SHA256 = "0ae4ccadafd899456f81e9f327fd22a4db08ac2ba177761dadc97a578e0a2d18"
EXPECTED_VERSION = "guarded-wallet 0.6.1 checked-deviation"
OWNER_IDENTITY_PATH = Path.home() / ".config" / "stellar" / "identity" / "guarded-owner.toml"
USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"
USDC_ASSET = Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5")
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
BAND_MIN = 95_000_000      # $0.95, 8 decimals
BAND_MAX = 105_000_000     # $1.05, 8 decimals


def signer_from_identity(path: Path) -> Keypair:
    with open(path, "rb") as f:
        return Keypair.from_mnemonic_phrase(tomllib.load(f)["seed_phrase"])


def tx_hash_of(assembled) -> str:
    try:
        return assembled.built_transaction.hash().hex()
    except Exception:
        try:
            return assembled.built_transaction.transaction.hash().hex()
        except Exception:
            return "?"


def invoke(client, fn, params, source, signer, read_only=False):
    assembled = client.invoke(fn, params, source=source, signer=signer)
    if read_only:
        assembled.simulate()
        return assembled.result()
    result = assembled.sign_and_submit()
    print(f"  {fn}: tx {tx_hash_of(assembled)} -> {result}")
    return tx_hash_of(assembled)


def balance_of(sac_client, addr, signer) -> int:
    r = sac_client.invoke("balance", [scval.to_address(addr)], source=OWNER, signer=signer)
    r.simulate()
    return scval_to_py(r.result())


def horizon_tx(horizon, tx_hash):
    """Fetch a tx from Horizon; return (ledger, source_account, successful)."""
    tx = horizon.transactions().transaction(tx_hash).call()
    return tx["ledger"], tx["source_account"], tx["successful"]


def upload_wasm(server, signer, wasm: bytes):
    """Mirror ContractClient.upload_contract_wasm but return (wasm_id, tx_hash)."""
    builder = (
        TransactionBuilder(
            Account(signer.public_key, 0), Network.TESTNET_NETWORK_PASSPHRASE, base_fee=100
        )
        .append_upload_contract_wasm_op(wasm)
        .set_timeout(300)
    )
    atx = AssembledTransaction(
        builder, server, signer, lambda v: scval.from_bytes(v), 120
    )
    wasm_id = atx.simulate().sign_and_submit(force=True)
    assert isinstance(wasm_id, bytes)
    return wasm_id, tx_hash_of(atx)


def create_vault(server, signer, wasm_id: bytes):
    """Mirror ContractClient.create_contract but return (vault_id, tx_hash)."""
    builder = (
        TransactionBuilder(
            Account(signer.public_key, 0), Network.TESTNET_NETWORK_PASSPHRASE, base_fee=100
        )
        .append_create_contract_op(wasm_id, signer.public_key, None, None)
        .set_timeout(300)
    )
    atx = AssembledTransaction(
        builder, server, signer, lambda v: scval.from_address(v).address, 120
    )
    vault_id = atx.simulate(True).sign_and_submit(force=True)
    assert isinstance(vault_id, str)
    return vault_id, tx_hash_of(atx)


def simulate_revert(server, source, signer, contract_id, fn, params, label, expect, expect_reason):
    """Simulate a call expected to revert; print the error + blocked event."""
    account = server.load_account(source)
    tx = (
        TransactionBuilder(account, Network.TESTNET_NETWORK_PASSPHRASE, base_fee=100)
        .append_invoke_contract_function_op(contract_id, fn, params)
        .set_timeout(300)
        .build()
    )
    resp = server.simulate_transaction(tx)
    print(f"  [{label}] simulate error: {resp.error}")
    seen = []
    for e in (resp.events or []):
        try:
            raw = base64.b64decode(e)
            for word in (b"blocked", b"price", b"out_of_band", b"deviation",
                         b"stale", b"missing", b"expired", b"revoked",
                         b"per_tx_cap", b"recipient", b"daily_cap"):
                if word in raw:
                    seen.append(word.decode())
        except Exception:
            pass
    print(f"  [{label}] diagnostic event words: {sorted(set(seen))}")
    assert resp.error, f"{label}: expected a revert, simulation succeeded!"
    assert f"Error(Contract, {expect})" in str(resp.error), \
        f"{label}: expected {expect}, got {resp.error}"
    assert expect_reason.encode() in b" ".join(
        base64.b64decode(e) for e in (resp.events or [])), \
        f"{label}: expected reason {expect_reason} in events"
    return resp.error


def scval_to_py(v):
    """Convert a raw ScVal result to a Python value (dispatch on SCValType)."""
    if isinstance(v, int):
        return v
    t = v.type
    if t == SCValType.SCV_U64:
        return v.u64.uint64
    if t == SCValType.SCV_U32:
        return v.u32.uint32
    if t == SCValType.SCV_I128:
        return v.i128.hi.int64 * (1 << 64) + v.i128.lo.uint64
    if t == SCValType.SCV_STRING:
        return v.str.sc_string.decode()
    if t == SCValType.SCV_SYMBOL:
        return v.sym.sc_symbol.decode()
    if t == SCValType.SCV_ADDRESS:
        return scval.from_address(v).address
    if t == SCValType.SCV_MAP:
        return {scval_to_py(e.key): scval_to_py(e.val) for e in v.map.sc_map}
    if t == SCValType.SCV_BOOL:
        return v.b
    return v


def probe_live_feeds():
    """Read both live feeds; return (reflector_age_s, redstone_age_s, price_a8, price_b8)."""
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
    return now - ts_a, now - ts_b, price_a // 10**6, price_b


def main() -> int:
    owner = signer_from_identity(OWNER_IDENTITY_PATH)
    assert owner.public_key == OWNER
    server = SorobanServer(RPC_URL)
    horizon = Server(HORIZON_URL)
    print(f"rpc health: {server.get_health().status}")

    print("0a. wasm hash check (STOP if it differs from the built 0.6.1 wasm)")
    wasm = WASM_PATH.read_bytes()
    wasm_sha = hashlib.sha256(wasm).hexdigest()
    print(f"  wasm sha256: {wasm_sha}")
    assert wasm_sha == EXPECTED_WASM_SHA256, \
        f"wasm hash mismatch! got {wasm_sha}, expected {EXPECTED_WASM_SHA256}"

    print("0b. live oracle probe (band $0.95-$1.05; both feeds must be fresh, agreeing, in band)")
    age_a, age_b, a8, b8 = probe_live_feeds()
    assert age_a < MAX_A, f"Reflector stale ({age_a}s >= {MAX_A}s); wait for a fresh tick"
    assert age_b < MAX_B, f"RedStone stale ({age_b}s >= {MAX_B}s); wait for a fresh tick"
    assert BAND_MIN <= a8 <= BAND_MAX and BAND_MIN <= b8 <= BAND_MAX, \
        f"live price out of band already (a8={a8}, b8={b8}); proof needs an in-band start"
    print(f"  NOTE: live prices ${a8 / 10**8:.8f} / ${b8 / 10**8:.8f} are inside the "
          "$0.95-$1.05 band — the good pay must pass.")

    print("0c. DEX swap if needed: owner holds ~2 USDC; swap XLM -> 100 USDC (send_max 100 XLM)")
    sac_pre = ContractClient(USDC, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)
    owner_usdc = balance_of(sac_pre, OWNER, owner)
    print(f"  owner USDC (stroops): {owner_usdc} = {owner_usdc / 10**7:.7f} USDC")
    h_swap = None
    if owner_usdc < FUND_AMOUNT:
        account = horizon.load_account(OWNER)
        before = {b.get("asset_code", "XLM"): b["balance"]
                  for b in horizon.accounts().account_id(OWNER).call()["balances"]}
        print(f"  owner balances before: {before}")
        tx = (
            TransactionBuilder(account, Network.TESTNET_NETWORK_PASSPHRASE, base_fee=100)
            .append_path_payment_strict_receive_op(
                destination=OWNER,
                send_asset=Asset.native(),
                send_max="100",
                dest_asset=USDC_ASSET,
                dest_amount="100",
                path=[],
            )
            .set_timeout(300)
            .build()
        )
        tx.sign(owner)
        resp = horizon.submit_transaction(tx)
        h_swap = resp["hash"]
        print(f"  DEX swap tx {h_swap} (ledger {resp.get('ledger')})")
        after = {b.get("asset_code", "XLM"): b["balance"]
                 for b in horizon.accounts().account_id(OWNER).call()["balances"]}
        print(f"  owner balances after: {after}")
        xlm_spent = float(before["XLM"]) - float(after["XLM"])
        usdc_got = float(after.get("USDC", "0")) - float(before.get("USDC", "0"))
        print(f"  rate paid: {xlm_spent / usdc_got:.6f} XLM/USDC "
              f"({xlm_spent:.7f} XLM for {usdc_got:.7f} USDC)")
        assert usdc_got >= 100, f"swap delivered {usdc_got} USDC, need 100"
    else:
        print("  owner already holds >= 100 USDC — no swap needed")

    print("1. deploy new Vault #10 (guarded-wallet 0.6.1 checked-deviation)")
    wasm_id, h_upload = upload_wasm(server, owner, wasm)
    print(f"  wasm id: {wasm_id.hex()}")
    print(f"  upload tx: {h_upload}")
    vault_id, h_create = create_vault(server, owner, wasm_id)
    print(f"  VAULT #10: {vault_id}")
    print(f"  create tx: {h_create}")
    led_u, src_u, ok_u = horizon_tx(horizon, h_upload)
    print(f"  Horizon upload: ledger {led_u}, source {src_u}, successful {ok_u}")
    assert src_u == OWNER and ok_u
    led_c, src_c, ok_c = horizon_tx(horizon, h_create)
    print(f"  Horizon create: ledger {led_c}, source {src_c}, successful {ok_c}")
    assert src_c == OWNER and ok_c

    sac = ContractClient(USDC, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)
    vault = ContractClient(vault_id, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)

    print("2. balances before")
    print(f"  owner USDC: {balance_of(sac, OWNER, owner)}")
    print(f"  vault USDC: {balance_of(sac, vault_id, owner)}")
    print(f"  merchant USDC: {balance_of(sac, MERCHANT, owner)}")

    print("3. init (caps 50,000,000 / 200,000,000 = 5 / 20 USDC, expiry now+365d)")
    expiry = int(time.time()) + 365 * 86400
    h_init = invoke(vault, "init", [scval.to_address(OWNER), scval.to_address(USDC),
                                    scval.to_int128(PER_TX_CAP), scval.to_int128(DAILY_CAP),
                                    scval.to_uint64(expiry)], OWNER, owner)
    print(f"  expiry: {expiry}")
    led, src, ok = horizon_tx(horizon, h_init)
    print(f"  Horizon: ledger {led}, source {src}, successful {ok}")
    assert src == OWNER and ok

    print("4. set_guard (Reflector EXT + RedStone adapter, defaults 3600/43200/200 + band 0.95-1.05)")
    h_guard = invoke(vault, "set_guard", [scval.to_address(REFLECTOR_EXT),
                                          scval.to_address(REDSTONE_ADAPTER)], OWNER, owner)
    led, src, ok = horizon_tx(horizon, h_guard)
    print(f"  Horizon: ledger {led}, source {src}, successful {ok}")
    assert src == OWNER and ok
    guard = scval_to_py(invoke(vault, "get_guard", [], OWNER, owner, read_only=True))
    print(f"  guard config: {guard}")
    assert guard["max_staleness_a"] == MAX_A, f"guard max_staleness_a {guard['max_staleness_a']} != {MAX_A}"
    assert guard["max_staleness_b"] == MAX_B, f"guard max_staleness_b {guard['max_staleness_b']} != {MAX_B}"
    assert guard["max_deviation_bps"] == MAX_DEV, f"guard max_deviation_bps {guard['max_deviation_bps']} != {MAX_DEV}"
    assert guard["min_price"] == BAND_MIN, f"guard min_price {guard['min_price']} != {BAND_MIN}"
    assert guard["max_price"] == BAND_MAX, f"guard max_price {guard['max_price']} != {BAND_MAX}"
    version = scval_to_py(invoke(vault, "version", [], OWNER, owner, read_only=True))
    print(f"  version: {version}")
    assert version == EXPECTED_VERSION, f"version mismatch: {version!r} != {EXPECTED_VERSION!r}"

    print("5. add_recipient (merchant)")
    h_recip = invoke(vault, "add_recipient", [scval.to_address(MERCHANT)], OWNER, owner)
    led, src, ok = horizon_tx(horizon, h_recip)
    print(f"  Horizon: ledger {led}, source {src}, successful {ok}")
    assert src == OWNER and ok

    print("6. fund vault: SAC transfer 100 USDC owner -> vault")
    h_fund = invoke(sac, "transfer", [scval.to_address(OWNER), scval.to_address(vault_id),
                                      scval.to_int128(FUND_AMOUNT)], OWNER, owner)
    led, src, ok = horizon_tx(horizon, h_fund)
    print(f"  Horizon: ledger {led}, source {src}, successful {ok}")
    assert src == OWNER and ok

    print("7. GOOD PAY: $5 vault -> merchant (fixed 0.6.1 contract)")
    age_a2, age_b2, a8_2, b8_2 = probe_live_feeds()
    print(f"  ages at pay time: Reflector {age_a2}s, RedStone {age_b2}s; "
          f"prices ${a8_2 / 10**8:.8f} / ${b8_2 / 10**8:.8f}")
    h_pay = invoke(vault, "pay", [scval.to_address(MERCHANT),
                                  scval.to_int128(PAY_AMOUNT)], OWNER, owner)
    led_pay, src_pay, ok_pay = horizon_tx(horizon, h_pay)
    print(f"  Horizon: ledger {led_pay}, source {src_pay}, successful {ok_pay}")
    assert src_pay == OWNER and ok_pay
    print(f"  vault spent today: {invoke(vault, 'get_spent_today', [], OWNER, owner, read_only=True)}")

    print("8. BLOCKED pay proof: set_guard_params(3600, 43200, 0) forces a deviation block")
    h_tighten = invoke(vault, "set_guard_params", [scval.to_uint64(MAX_A), scval.to_uint64(MAX_B),
                                                   scval.to_uint32(0)], OWNER, owner)
    led, src, ok = horizon_tx(horizon, h_tighten)
    print(f"  Horizon tighten: ledger {led}, source {src}, successful {ok}")
    assert src == OWNER and ok
    vault_before = balance_of(sac, vault_id, owner)
    merch_before = balance_of(sac, MERCHANT, owner)
    print(f"  balances before blocked attempt: vault {vault_before}, merchant {merch_before}")
    simulate_revert(server, OWNER, owner, vault_id, "pay",
                    [scval.to_address(MERCHANT), scval.to_int128(PAY_AMOUNT)],
                    "forced-deviation-block", "#12", "deviation")
    vault_after = balance_of(sac, vault_id, owner)
    merch_after = balance_of(sac, MERCHANT, owner)
    print(f"  balances after blocked attempt: vault {vault_after}, merchant {merch_after}")
    assert vault_before == vault_after and merch_before == merch_after, \
        "USDC moved during the blocked attempt!"
    print("   restore set_guard_params(3600, 43200, 200)")
    h_restore = invoke(vault, "set_guard_params", [scval.to_uint64(MAX_A), scval.to_uint64(MAX_B),
                                                   scval.to_uint32(MAX_DEV)], OWNER, owner)
    led, src, ok = horizon_tx(horizon, h_restore)
    print(f"  Horizon restore: ledger {led}, source {src}, successful {ok}")
    assert src == OWNER and ok

    print("9. RECOVERY pay: $5 vault -> merchant after the restore")
    h_recovery = invoke(vault, "pay", [scval.to_address(MERCHANT),
                                       scval.to_int128(PAY_AMOUNT)], OWNER, owner)
    led_rec, src_rec, ok_rec = horizon_tx(horizon, h_recovery)
    print(f"  Horizon: ledger {led_rec}, source {src_rec}, successful {ok_rec}")
    assert src_rec == OWNER and ok_rec

    print("10. balances after (smallest units, 7 decimals)")
    print(f"  owner USDC: {balance_of(sac, OWNER, owner)}")
    print(f"  vault USDC: {balance_of(sac, vault_id, owner)}")
    print(f"  merchant USDC: {balance_of(sac, MERCHANT, owner)}")
    print(f"  vault spent today: {invoke(vault, 'get_spent_today', [], OWNER, owner, read_only=True)}")
    print(f"\nVAULT #10: {vault_id}")
    print(f"WASM_SHA256={wasm_sha}")
    print(f"VERSION={version}")
    print(f"H_UPLOAD={h_upload}")
    print(f"H_CREATE={h_create}")
    print(f"H_SWAP={h_swap}")
    print(f"H_INIT={h_init}")
    print(f"H_SET_GUARD={h_guard}")
    print(f"H_ADD_RECIPIENT={h_recip}")
    print(f"H_FUND={h_fund}")
    print(f"H_GOOD_PAY={h_pay} LEDGER={led_pay}")
    print(f"H_TIGHTEN={h_tighten}")
    print(f"H_RESTORE={h_restore}")
    print(f"H_RECOVERY_PAY={h_recovery} LEDGER={led_rec}")
    print(f"REDSTONE_AGE_AT_GOOD_PAY={age_b2}")
    print(f"REFLECTOR_AGE_AT_GOOD_PAY={age_a2}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
