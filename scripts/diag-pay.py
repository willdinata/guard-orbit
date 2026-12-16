#!/usr/bin/env python3
"""Diagnose the pay simulation failure: build the invoke tx manually and
print the raw simulate response (error + diagnostic events)."""
import json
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

VAULT = "CCKAEUDT6ELZMQ225Q2QMQKBJPJ2CQAMV54S7FFRKSP2YEUK67CPKONL"
OWNER = "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3"
MERCHANT = "GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX"

with open(Path.home() / ".config" / "stellar" / "identity" / "guarded-owner.toml", "rb") as f:
    signer = Keypair.from_mnemonic_phrase(tomllib.load(f)["seed_phrase"])

server = SorobanServer("https://soroban-testnet.stellar.org")
account = server.load_account(OWNER)
tx = (
    TransactionBuilder(account, Network.TESTNET_NETWORK_PASSPHRASE, base_fee=100)
    .append_invoke_contract_function_op(
        VAULT, "pay", [scval.to_address(MERCHANT), scval.to_int128(100_000)]
    )
    .set_timeout(300)
    .build()
)
resp = server.simulate_transaction(tx)
print("error:", resp.error)
print("latest_ledger:", resp.latest_ledger)
if resp.results:
    for r in resp.results:
        print("auth:", r.auth)
        print("retval:", r.retval)
        print("events:", json.dumps(r.events, default=str)[:2000] if r.events else None)
print("transaction_data:", str(resp.transaction_data)[:500])
