#!/usr/bin/env python3
"""Buy testnet USDC on the Stellar testnet DEX with testnet XLM.

Why: Circle faucet is rate-limited until ~04:15 WIB 18 Dec ("Limit
exceeded"). The testnet DEX has live XLM/USDC liquidity (best ask
~0.1094 XLM/USDC, next ~0.1188, deep book), and the owner holds
~19,997 testnet XLM. A PathPaymentStrictReceive for 5 USDC costs
well under 10 XLM at the live order book.

Testnet only. Secrets are derived in-memory from the CLI identity
seed phrase and are NEVER printed. Only public keys and tx hashes.
"""
import tomllib
from pathlib import Path

from stellar_sdk import Asset, Keypair, Network, Server, TransactionBuilder

HORIZON_URL = "https://horizon-testnet.stellar.org"
IDENTITY_PATH = Path.home() / ".config" / "stellar" / "identity" / "guarded-owner.toml"
USDC = Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5")
DEST_AMOUNT = "5"   # USDC to receive
SEND_MAX = "10"     # max XLM to spend (generous vs ~0.6 XLM order-book cost)


def main() -> int:
    with open(IDENTITY_PATH, "rb") as f:
        kp = Keypair.from_mnemonic_phrase(tomllib.load(f)["seed_phrase"])
    server = Server(HORIZON_URL)
    account = server.load_account(kp.public_key)

    def balances():
        acct = server.accounts().account_id(kp.public_key).call()
        return {b.get("asset_code", "XLM"): b["balance"] for b in acct["balances"]}

    print(f"owner {kp.public_key} balances before: {balances()}")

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

    after_bal = balances()
    print(f"owner balances after: {after_bal}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
