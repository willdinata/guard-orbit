#!/usr/bin/env python3
"""Add a USDC trustline (ChangeTrust) for the owner and the merchant on
Stellar TESTNET.

Diagnosis: the Circle faucet's 20 testnet USDC never landed — Horizon shows
the owner with subentry_count 0 and only an XLM balance, and no USDC payment
in the owner's payment history. A Stellar payment to an account with no
trustline for the asset cannot be received, so the faucet payment was
rejected / never sent. Fix: create the trustline first, then re-request.

Secrets are derived in-memory from the CLI identity seed phrases and are
NEVER printed. Only public keys and tx hashes are printed.
"""
import tomllib
from pathlib import Path

from stellar_sdk import Asset, Keypair, Network, Server, TransactionBuilder

HORIZON_URL = "https://horizon-testnet.stellar.org"
USDC = Asset("USDC", "GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5")
LIMIT = "100000"


def keypair(name: str) -> Keypair:
    path = Path.home() / ".config" / "stellar" / "identity" / f"{name}.toml"
    with open(path, "rb") as f:
        return Keypair.from_mnemonic_phrase(tomllib.load(f)["seed_phrase"])


def add_trustline(server: Server, kp: Keypair) -> str:
    account = server.load_account(kp.public_key)
    tx = (
        TransactionBuilder(account, Network.TESTNET_NETWORK_PASSPHRASE, base_fee=100)
        .append_change_trust_op(USDC, LIMIT)
        .set_timeout(300)
        .build()
    )
    tx.sign(kp)
    resp = server.submit_transaction(tx)
    tx_hash = resp["hash"]
    print(f"  {kp.public_key}: ChangeTrust USDC tx {tx_hash} (ledger {resp.get('ledger')})")
    return tx_hash


def main() -> int:
    server = Server(HORIZON_URL)
    for name in ("guarded-owner", "guarded-merchant"):
        print(f"Adding USDC trustline for {name}...")
        add_trustline(server, keypair(name))
    print("Done. Verify with Horizon /accounts/<addr> — both should show a USDC balance entry (0.0000000).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
