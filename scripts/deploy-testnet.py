#!/usr/bin/env python3
"""Deploy the Guarded Wallet to Stellar TESTNET via the Python stellar-sdk.

Why Python and not `stellar contract deploy`? The Stellar CLI's HTTP client
does not reach soroban-testnet.stellar.org from this VM (egress proxy), while
Python `requests` honours the proxy env vars and connects fine. Same wasm,
same network, same result — only the transport differs.

Usage:
    /tmp/stellar-venv/bin/python scripts/deploy-testnet.py

Reads the owner secret from the Stellar CLI identity file
(~/.config/stellar/identity/guarded-owner.toml). The secret is NEVER printed
or logged. Output: contract ID only (plus RPC health / wasm hash).
"""
import sys
import tomllib
from pathlib import Path

from stellar_sdk import Keypair, Network, SorobanServer
from stellar_sdk.contract import ContractClient

RPC_URL = "https://soroban-testnet.stellar.org"
WASM_PATH = Path(__file__).resolve().parent.parent / "target" / "wasm32v1-none" / "release" / "guarded_wallet.wasm"
IDENTITY_PATH = Path.home() / ".config" / "stellar" / "identity" / "guarded-owner.toml"

def main() -> int:
    with open(IDENTITY_PATH, "rb") as f:
        identity = tomllib.load(f)
    # The CLI identity file stores a BIP39 seed phrase (not a raw secret).
    # Derive the keypair from it in-memory; never print or log the phrase.
    phrase = identity.get("seed_phrase")
    if not phrase:
        print("ERROR: no seed_phrase in identity file", file=sys.stderr)
        return 1
    signer = Keypair.from_mnemonic_phrase(phrase)
    print(f"owner: {signer.public_key}")

    server = SorobanServer(RPC_URL)
    health = server.get_health()
    print(f"rpc health: {health.status}")

    wasm = WASM_PATH.read_bytes()
    print(f"wasm: {len(wasm)} bytes from {WASM_PATH}")
    wasm_id = ContractClient.upload_contract_wasm(
        wasm, signer.public_key, signer, server, Network.TESTNET_NETWORK_PASSPHRASE
    )
    print(f"wasm id: {wasm_id.hex()}")
    contract_id = ContractClient.create_contract(
        wasm_id, signer.public_key, signer, server, None, None,
        Network.TESTNET_NETWORK_PASSPHRASE,
    )
    print(f"contract id: {contract_id}")
    return 0

if __name__ == "__main__":
    raise SystemExit(main())
