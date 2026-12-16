#!/usr/bin/env python3
"""Invoke Guarded Wallet functions on Stellar TESTNET via the Python SDK.

Usage:
    /tmp/stellar-venv/bin/python scripts/testnet-invoke.py <contract-id> <fn> [args...]

Functions: init, add_recipient, remove_recipient, revoke, pay, get_config,
get_allowlist, get_spent_today, get_balance, version, set_caps, set_expiry,
get_pending_caps, set_guard, set_guard_params, get_guard.

init sets expiry to now + 365 days (unix seconds). set_expiry takes a unix
timestamp (0 = never expires). set_caps takes per-tx and daily caps in
smallest units; raises take effect after a 24h delay, lowers are immediate.
set_guard takes the two oracle feed contract IDs (feed A = Reflector SEP-40,
feed B = RedStone adapter) and installs the default guard parameters
(max_staleness 7200s, max_deviation_bps 200). set_guard_params takes
max_staleness (seconds) and max_deviation_bps. Until set_guard is called,
pay is blocked (fail-closed).

Amounts are in the token's smallest units (USDC/XLM: 7 decimals).
The owner secret is derived in-memory from the CLI identity seed phrase;
it is NEVER printed or logged. Only public keys, contract IDs and tx hashes
are printed.
"""
import sys
import tomllib
from pathlib import Path

from stellar_sdk import Address, Keypair, Network, SorobanServer, scval
from stellar_sdk.contract import ContractClient

RPC_URL = "https://soroban-testnet.stellar.org"
IDENTITY_PATH = Path.home() / ".config" / "stellar" / "identity" / "guarded-owner.toml"
USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"
OWNER = "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3"
MERCHANT = "GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX"
REFLECTOR_EXT = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63"
REDSTONE_ADAPTER = "CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3"


def signer_from_identity() -> Keypair:
    with open(IDENTITY_PATH, "rb") as f:
        identity = tomllib.load(f)
    return Keypair.from_mnemonic_phrase(identity["seed_phrase"])


def main() -> int:
    if len(sys.argv) < 3:
        print(__doc__)
        return 2
    contract_id, fn = sys.argv[1], sys.argv[2]
    signer = signer_from_identity()
    assert signer.public_key == OWNER, "identity mismatch"
    client = ContractClient(contract_id, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)

    if fn == "init":
        import time
        expiry = int(time.time()) + 365 * 86400
        print(f"expiry (now + 365d): {expiry}")
        params = [scval.to_address(OWNER), scval.to_address(USDC),
                  scval.to_int128(500_000), scval.to_int128(1_000_000),
                  scval.to_uint64(expiry)]
    elif fn == "init_xlm":
        from stellar_sdk import Asset
        xlm_sac = Asset.native().contract_id(Network.TESTNET_NETWORK_PASSPHRASE)
        print(f"xlm sac: {xlm_sac}")
        params = [scval.to_address(OWNER), scval.to_address(xlm_sac),
                  scval.to_int128(500_000), scval.to_int128(1_000_000)]
    elif fn in ("add_recipient", "remove_recipient"):
        params = [scval.to_address(sys.argv[3] if len(sys.argv) > 3 else MERCHANT)]
    elif fn == "pay":
        params = [scval.to_address(sys.argv[3]), scval.to_int128(int(sys.argv[4]))]
    elif fn == "set_caps":
        params = [scval.to_int128(int(sys.argv[3])), scval.to_int128(int(sys.argv[4]))]
    elif fn == "set_expiry":
        params = [scval.to_uint64(int(sys.argv[3]))]
    elif fn == "set_guard":
        feed_a = sys.argv[3] if len(sys.argv) > 3 else REFLECTOR_EXT
        feed_b = sys.argv[4] if len(sys.argv) > 4 else REDSTONE_ADAPTER
        params = [scval.to_address(feed_a), scval.to_address(feed_b)]
    elif fn == "set_guard_params":
        params = [scval.to_uint64(int(sys.argv[3])), scval.to_uint32(int(sys.argv[4]))]
    elif fn in ("revoke", "get_config", "get_allowlist", "get_spent_today",
                "get_balance", "version", "get_pending_caps", "get_guard"):
        params = []
    else:
        print(f"unknown function: {fn}", file=sys.stderr)
        return 2

    READ_ONLY = {"get_config", "get_allowlist", "get_spent_today", "get_balance", "version", "get_pending_caps", "get_guard"}
    assembled = client.invoke(fn, params, source=OWNER, signer=signer)
    if fn in READ_ONLY:
        assembled.simulate()
        print(f"function: {fn}")
        print(f"result: {assembled.result()}")
        return 0
    result = assembled.sign_and_submit()
    tx_hash = None
    try:
        tx_hash = assembled.built_transaction.hash().hex()
    except Exception:
        try:
            tx_hash = assembled.built_transaction.transaction.hash().hex()
        except Exception:
            tx_hash = None
    print(f"function: {fn}")
    if tx_hash:
        print(f"tx hash: {tx_hash}")
    print(f"result: {result}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
