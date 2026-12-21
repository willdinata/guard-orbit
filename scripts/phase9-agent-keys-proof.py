#!/usr/bin/env python3
"""Phase 4 testnet proof — per-agent session keys (Stellar TESTNET).

Deploys a NEW vault (Vault #9) from the Phase 4 contract (guarded-wallet
0.6.0, per-agent session keys) with the upscaled caps — per-tx 5 USDC
(50,000,000 units), daily 20 USDC (200,000,000 units) — installs the live
guard (Reflector External SEP-40 + RedStone adapter, 3600/43200/200 +
band 0.95-1.05), allowlists the merchant, funds it with 100 testnet USDC
(DEX-swapped from the owner's XLM first: the owner holds ~2 USDC), then
proves:

  1. grant_agent: owner grants the demo agent (per-tx 1 USDC, daily
     5 USDC, expiry 7 days) — tx hash + ledger.
  2. GOOD agent pay $1 vault -> merchant SIGNED BY THE AGENT KEY
     (transaction source must be the agent address — verified on
     Horizon; the owner key must NOT have signed it).
  3. BLOCKED pay: agent tries $5 (agent per-tx cap is 1 USDC) ->
     simulation reverts #15 AgentOverPerTxCap + diagnostic
     `blocked` / `agent_per_tx_cap` event (no tx hash, no USDC moved).
  4. revoke_agent: owner revokes the demo agent — tx hash + ledger.
  5. BLOCKED pay after revoke: agent tries $1 -> simulation reverts
     #13 AgentNotAuthorized + `blocked` / `agent_not_authorized`.
  6. Owner pay $1 from Vault #9 still works (owner path untouched).

Agent daily-cap budget: the good agent pay is $1 of the 5 USDC agent
daily cap. The MCP demo (Part 3) spends a second $1 through the same
key, for $2 total — inside the cap.

Vault #2 (Will's), Vault #7 and Vault #8 are NOT touched. Vault #9 is
owned by guarded-owner, same as Vault #7/#8.

Testnet only. Secrets are derived in-memory from the CLI identity seed
phrases and are NEVER printed. Only public keys, contract IDs and tx hashes.
"""
import base64
import json
import time
import tomllib
import urllib.request
from pathlib import Path

from stellar_sdk import (
    Asset,
    Keypair,
    Network,
    Server,
    SorobanServer,
    TransactionBuilder,
    scval,
)
from stellar_sdk.contract import ContractClient

RPC_URL = "https://soroban-testnet.stellar.org"
HORIZON_URL = "https://horizon-testnet.stellar.org"
WASM_PATH = Path(__file__).resolve().parent.parent / "target" / "wasm32v1-none" / "release" / "guarded_wallet.wasm"
OWNER_IDENTITY_PATH = Path.home() / ".config" / "stellar" / "identity" / "guarded-owner.toml"
AGENT_IDENTITY_PATH = Path.home() / ".config" / "stellar" / "identity" / "agent-demo.toml"
USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"
USDC_ASSET = Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5")
OWNER = "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3"
MERCHANT = "GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX"
REFLECTOR_EXT = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63"
REDSTONE_ADAPTER = "CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3"

PER_TX_CAP = 50_000_000    # 5 USDC
DAILY_CAP = 200_000_000    # 20 USDC
FUND_AMOUNT = 1_000_000_000  # 100 USDC
AGENT_PER_TX_CAP = 10_000_000  # 1 USDC
AGENT_DAILY_CAP = 50_000_000   # 5 USDC
AGENT_PAY = 10_000_000       # 1 USDC
AGENT_OVER_PAY = 50_000_000  # 5 USDC — over the agent per-tx cap of 1
OWNER_PAY = 10_000_000       # 1 USDC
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
    return r.result()


def horizon_tx(horizon, tx_hash):
    """Fetch a tx from Horizon; return (ledger, source_account, successful)."""
    tx = horizon.transactions().transaction(tx_hash).call()
    return tx["ledger"], tx["source_account"], tx["successful"]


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
                         b"per_tx_cap", b"recipient", b"daily_cap",
                         b"agent_not_authorized", b"agent_expired",
                         b"agent_per_tx_cap", b"agent_daily_cap"):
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
    agent = signer_from_identity(AGENT_IDENTITY_PATH)
    AGENT = agent.public_key
    print(f"AGENT public key: {AGENT}")
    server = SorobanServer(RPC_URL)
    horizon = Server(HORIZON_URL)
    print(f"rpc health: {server.get_health().status}")

    print("0. live oracle probe (band $0.95-$1.05; both feeds must be fresh, agreeing, in band)")
    age_a, age_b, a8, b8 = probe_live_feeds()
    assert age_a < MAX_A, f"Reflector stale ({age_a}s >= {MAX_A}s); wait for a fresh tick"
    assert age_b < MAX_B, f"RedStone stale ({age_b}s >= {MAX_B}s); wait for a fresh tick"
    assert BAND_MIN <= a8 <= BAND_MAX and BAND_MIN <= b8 <= BAND_MAX, \
        f"live price out of band already (a8={a8}, b8={b8}); band proof needs an in-band start"
    print(f"  NOTE: live prices ${a8 / 10**8:.8f} / ${b8 / 10**8:.8f} are inside the "
          "$0.95-$1.05 band — the good agent pay must pass.")

    print("0b. DEX swap: owner holds ~2 USDC; swap XLM -> 100 USDC (send_max 100 XLM)")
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
    print(f"  DEX swap tx {resp['hash']} (ledger {resp.get('ledger')})")
    after = {b.get("asset_code", "XLM"): b["balance"]
             for b in horizon.accounts().account_id(OWNER).call()["balances"]}
    print(f"  owner balances after: {after}")
    xlm_spent = float(before["XLM"]) - float(after["XLM"])
    usdc_got = float(after.get("USDC", "0")) - float(before.get("USDC", "0"))
    print(f"  rate paid: {xlm_spent / usdc_got:.6f} XLM/USDC "
          f"({xlm_spent:.7f} XLM for {usdc_got:.7f} USDC)")
    assert usdc_got >= 100, f"swap delivered {usdc_got} USDC, need 100"

    print("0c. agent account (Friendbot-funded for XLM fees only; never holds USDC)")
    acct = horizon.accounts().account_id(AGENT).call()
    xlm = [b["balance"] for b in acct["balances"] if b["asset_type"] == "native"]
    print(f"  agent XLM: {xlm}, USDC trustlines: "
          f"{[b for b in acct['balances'] if b.get('asset_code') == 'USDC']}")
    assert xlm and float(xlm[0]) > 0, "agent has no XLM — fund via Friendbot first"

    print("1. deploy new Phase 4 vault (guarded-wallet 0.6.0)")
    wasm = WASM_PATH.read_bytes()
    wasm_id = ContractClient.upload_contract_wasm(
        wasm, owner.public_key, owner, server, Network.TESTNET_NETWORK_PASSPHRASE
    )
    print(f"  wasm id: {wasm_id.hex()}")
    vault_id = ContractClient.create_contract(
        wasm_id, owner.public_key, owner, server, None, None,
        Network.TESTNET_NETWORK_PASSPHRASE,
    )
    print(f"  VAULT #9 (Phase 4, agent keys + upscaled caps): {vault_id}")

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
    print("4. set_guard (Reflector EXT + RedStone adapter, defaults 3600/43200/200 + band 0.95-1.05)")
    h_guard = invoke(vault, "set_guard", [scval.to_address(REFLECTOR_EXT),
                                          scval.to_address(REDSTONE_ADAPTER)], OWNER, owner)
    print(f"  guard config: {invoke(vault, 'get_guard', [], OWNER, owner, read_only=True)}")
    print(f"  version: {invoke(vault, 'version', [], OWNER, owner, read_only=True)}")
    print("5. add_recipient (merchant)")
    h_recip = invoke(vault, "add_recipient", [scval.to_address(MERCHANT)], OWNER, owner)

    print("6. fund vault: SAC transfer 100 USDC owner -> vault")
    h_fund = invoke(sac, "transfer", [scval.to_address(OWNER), scval.to_address(vault_id),
                                      scval.to_int128(FUND_AMOUNT)], OWNER, owner)

    print("7. GRANT agent: per-tx 1 USDC, daily 5 USDC, expiry 7 days (owner signs)")
    agent_expiry = int(time.time()) + 7 * 86400
    h_grant = invoke(vault, "grant_agent", [scval.to_address(AGENT),
                                            scval.to_int128(AGENT_PER_TX_CAP),
                                            scval.to_int128(AGENT_DAILY_CAP),
                                            scval.to_uint64(agent_expiry)], OWNER, owner)
    print(f"  agent expiry: {agent_expiry}")
    print(f"  get_agent: {invoke(vault, 'get_agent', [scval.to_address(AGENT)], OWNER, owner, read_only=True)}")

    print("8. GOOD AGENT PAY: $1 vault -> merchant, SIGNED BY THE AGENT KEY")
    age_a2, age_b2, a8_2, b8_2 = probe_live_feeds()
    print(f"  ages at pay time: Reflector {age_a2}s, RedStone {age_b2}s; "
          f"prices ${a8_2 / 10**8:.8f} / ${b8_2 / 10**8:.8f}")
    h_agent_pay = invoke(vault, "agent_pay", [scval.to_address(AGENT),
                                              scval.to_address(MERCHANT),
                                              scval.to_int128(AGENT_PAY)], AGENT, agent)
    led, src, ok = horizon_tx(horizon, h_agent_pay)
    print(f"  Horizon: ledger {led}, source_account {src}, successful {ok}")
    assert src == AGENT, f"agent pay source is {src}, expected agent {AGENT}!"
    assert src != OWNER, "agent pay was signed by the OWNER — this must be the agent key"
    assert ok, "agent pay tx not successful on Horizon"
    print(f"  vault spent today: {invoke(vault, 'get_spent_today', [], OWNER, owner, read_only=True)}")
    print(f"  agent spent today: {invoke(vault, 'get_agent_spent_today', [scval.to_address(AGENT)], OWNER, owner, read_only=True)}")

    print("9. BLOCKED agent pay proof: agent tries $5 (agent per-tx cap is 1 USDC)")
    simulate_revert(server, AGENT, agent, vault_id, "agent_pay",
                    [scval.to_address(AGENT), scval.to_address(MERCHANT),
                     scval.to_int128(AGENT_OVER_PAY)],
                    "forced-agent-per-tx-cap-block", "#15", "agent_per_tx_cap")

    print("10. REVOKE agent (owner signs)")
    h_revoke = invoke(vault, "revoke_agent", [scval.to_address(AGENT)], OWNER, owner)
    print(f"  get_agent after revoke: {invoke(vault, 'get_agent', [scval.to_address(AGENT)], OWNER, owner, read_only=True)}")

    print("11. BLOCKED agent pay AFTER revoke: agent tries $1")
    simulate_revert(server, AGENT, agent, vault_id, "agent_pay",
                    [scval.to_address(AGENT), scval.to_address(MERCHANT),
                     scval.to_int128(AGENT_PAY)],
                    "forced-post-revoke-block", "#13", "agent_not_authorized")

    print("12. OWNER PAY still works: $1 vault -> merchant (owner path untouched)")
    h_owner_pay = invoke(vault, "pay", [scval.to_address(MERCHANT),
                                        scval.to_int128(OWNER_PAY)], OWNER, owner)
    led2, src2, ok2 = horizon_tx(horizon, h_owner_pay)
    print(f"  Horizon: ledger {led2}, source_account {src2}, successful {ok2}")
    assert src2 == OWNER and ok2

    print("13. balances after (smallest units, 7 decimals)")
    print(f"  owner USDC: {balance_of(sac, OWNER, owner)}")
    print(f"  vault USDC: {balance_of(sac, vault_id, owner)}")
    print(f"  merchant USDC: {balance_of(sac, MERCHANT, owner)}")
    print(f"  vault spent today: {invoke(vault, 'get_spent_today', [], OWNER, owner, read_only=True)}")
    print(f"  agent spent today: {invoke(vault, 'get_agent_spent_today', [scval.to_address(AGENT)], OWNER, owner, read_only=True)}")
    print(f"\nVAULT #9: {vault_id}")
    print(f"AGENT: {AGENT}")
    print(f"H_INIT={h_init}")
    print(f"H_SET_GUARD={h_guard}")
    print(f"H_ADD_RECIPIENT={h_recip}")
    print(f"H_FUND={h_fund}")
    print(f"H_GRANT={h_grant}")
    print(f"H_AGENT_PAY={h_agent_pay}")
    print(f"H_REVOKE={h_revoke}")
    print(f"H_OWNER_PAY={h_owner_pay}")
    print(f"REDSTONE_AGE_AT_GOOD_PAY={age_b2}")
    print(f"REFLECTOR_AGE_AT_GOOD_PAY={age_a2}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
