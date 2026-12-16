#!/usr/bin/env python3
"""Real-USDC flow for vault #1 (Guarded Agent Wallet, Stellar TESTNET).

Prerequisites (done 17 Dec):
  - Owner + merchant both hold a USDC trustline (scripts/add-usdc-trustlines.py).
  - Owner holds testnet USDC (Circle faucet re-request, after trustlines were added).
  - Vault #1 CDKCOJ7KBUUZDQPMWDTWCG5LS3NM7H5SQJCE4UHWPISSO2T5YP6Q3VVP is
    initialised (owner, USDC, per-tx cap 0.05, daily cap 0.10) with the
    merchant allowlisted.

Steps:
  1. SAC transfer: 1.0 USDC owner -> vault #1.
  2. Vault pay: 0.01 USDC (100,000 units) vault -> merchant.
  3. Verify balances on-chain via SAC balanceOf: vault, merchant, owner.

Secrets are derived in-memory from the CLI identity seed phrase and are
NEVER printed. Only public keys, contract IDs and tx hashes are printed.
"""
import tomllib
from pathlib import Path

from stellar_sdk import Keypair, Network, SorobanServer, scval
from stellar_sdk.contract import ContractClient

RPC_URL = "https://soroban-testnet.stellar.org"
IDENTITY_PATH = Path.home() / ".config" / "stellar" / "identity" / "guarded-owner.toml"
USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"
VAULT = "CDKCOJ7KBUUZDQPMWDTWCG5LS3NM7H5SQJCE4UHWPISSO2T5YP6Q3VVP"
OWNER = "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3"
MERCHANT = "GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX"


def signer_from_identity() -> Keypair:
    with open(IDENTITY_PATH, "rb") as f:
        return Keypair.from_mnemonic_phrase(tomllib.load(f)["seed_phrase"])


def invoke(client, fn, params, signer, read_only=False):
    assembled = client.invoke(fn, params, source=OWNER, signer=signer)
    if read_only:
        assembled.simulate()
        return assembled.result()
    result = assembled.sign_and_submit()
    try:
        tx_hash = assembled.built_transaction.hash().hex()
    except Exception:
        tx_hash = "?"
    print(f"  {fn}: tx {tx_hash} -> {result}")
    return result


def balance_of(sac_client, addr, signer) -> int:
    r = sac_client.invoke("balance", [scval.to_address(addr)], source=OWNER, signer=signer)
    r.simulate()
    return r.result()


def main() -> int:
    signer = signer_from_identity()
    sac = ContractClient(USDC, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)
    vault = ContractClient(VAULT, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)

    print("0. balances before (smallest units, 7 decimals)")
    print(f"  owner USDC: {balance_of(sac, OWNER, signer)}")
    print(f"  vault USDC: {balance_of(sac, VAULT, signer)}")
    print(f"  merchant USDC: {balance_of(sac, MERCHANT, signer)}")

    print("1. SAC transfer: 1.0 USDC owner -> vault #1")
    invoke(sac, "transfer", [scval.to_address(OWNER), scval.to_address(VAULT),
                             scval.to_int128(10_000_000)], signer)

    print("2. vault pay: 0.01 USDC vault -> merchant")
    invoke(vault, "pay", [scval.to_address(MERCHANT), scval.to_int128(100_000)], signer)

    print("3. balances after (smallest units, 7 decimals)")
    print(f"  owner USDC: {balance_of(sac, OWNER, signer)}")
    print(f"  vault USDC: {balance_of(sac, VAULT, signer)}")
    print(f"  merchant USDC: {balance_of(sac, MERCHANT, signer)}")
    print(f"  vault spent today: {invoke(vault, 'get_spent_today', [], signer, read_only=True)}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
