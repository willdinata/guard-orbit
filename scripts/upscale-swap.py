#!/usr/bin/env python3
"""Buy a large amount of testnet USDC on the Stellar testnet DEX with XLM.

Upscale swap (Phase 6): the owner holds ~19,985 testnet XLM and only
2 testnet USDC. The XLM/USDC order book is deep (best ask ~0.1094 XLM/USDC
for ~50 USDC, next ~0.1188 for ~1,392 USDC), so 200 USDC should cost
~24 XLM. send_max caps the spend; a PathPaymentStrictReceive either
delivers the full destination amount within send_max or fails atomically
(no partial fill, only the tx fee is lost on failure).

Usage:
    /tmp/stellar-venv/bin/python scripts/upscale-swap.py [dest_usdc] [send_max_xlm]
Defaults: 200 USDC, send_max 40 XLM.

Testnet only. Secrets are derived in-memory from the CLI identity seed
phrase and are NEVER printed. Only public keys and tx hashes.
"""
import sys
import tomllib
from pathlib import Path

from stellar_sdk import Asset, Keypair, Network, Server, TransactionBuilder

HORIZON_URL = "https://horizon-testnet.stellar.org"
IDENTITY_PATH = Path.home() / ".config" / "stellar" / "identity" / "guarded-owner.toml"
USDC = Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5")
DEST_AMOUNT = sys.argv[1] if len(sys.argv) > 1 else "200"   # USDC to receive
SEND_MAX = sys.argv[2] if len(sys.argv) > 2 else "40"       # max XLM to spend


def main() -> int:
    with open(IDENTITY_PATH, "rb") as f:
        kp = Keypair.from_mnemonic_phrase(tomllib.load(f)["seed_phrase"])
    server = Server(HORIZON_URL)
    account = server.load_account(kp.public_key)

    def balances():
        acct = server.accounts().account_id(kp.public_key).call()
        return {b.get("asset_code", "XLM"): b["balance"] for b in acct["balances"]}

    before = balances()
    print(f"owner {kp.public_key} balances before: {before}")
    print(f"swap: PathPaymentStrictReceive {DEST_AMOUNT} USDC, send_max {SEND_MAX} XLM")

    tx = (
        TransactionBuilder(account, Network.TESTNET_NETWORK_PASSPHRASE, base_fee=100)
        .append_path_payment_strict_receive_op(
            destination=kp.public_key,
            send_asset=Asset.native(),
            send_max=SEND_MAX,
            dest_asset=USDC,
            dest_amount=DEST_AMOUNT,
            path=[],
        )
        .set_timeout(300)
        .build()
    )
    tx.sign(kp)
    resp = server.submit_transaction(tx)
    print(f"DEX swap tx {resp['hash']} (ledger {resp.get('ledger')})")

    after = balances()
    print(f"owner balances after: {after}")
    xlm_spent = float(before["XLM"]) - float(after["XLM"])
    usdc_got = float(after.get("USDC", "0")) - float(before.get("USDC", "0"))
    print(f"rate paid: {xlm_spent / usdc_got:.6f} XLM/USDC "
          f"({xlm_spent:.7f} XLM for {usdc_got:.7f} USDC)")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
