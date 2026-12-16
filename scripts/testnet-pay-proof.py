#!/usr/bin/env python3
"""Proof vehicle: prove the vault's full pay path on testnet with a
self-issued TEST asset (the real USDC vault is unfunded until the Circle
faucet step, which needs a browser + reCAPTCHA).

Steps:
  1. Deploy the SAC for classic asset TEST:<owner> (issuer = owner).
  2. Init vault #3 with that SAC as its token.
  3. Classic payment: issuer pays 1.0 TEST to the vault contract.
  4. add_recipient(merchant), pay 0.01 TEST to merchant.
  5. Print SAC balances of vault + merchant.

Only public keys, contract IDs and tx hashes are printed. The owner secret
is derived in-memory from the CLI identity seed phrase, never printed.
"""
import sys
import tomllib
from pathlib import Path

from stellar_sdk import Asset, Keypair, Network, SorobanServer, scval
from stellar_sdk.contract import ContractClient

RPC_URL = "https://soroban-testnet.stellar.org"
HORIZON_URL = "https://horizon-testnet.stellar.org"
IDENTITY_PATH = Path.home() / ".config" / "stellar" / "identity" / "guarded-owner.toml"
VAULT = "CCKAEUDT6ELZMQ225Q2QMQKBJPJ2CQAMV54S7FFRKSP2YEUK67CPKONL"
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


def main() -> int:
    signer = signer_from_identity()
    server = SorobanServer(RPC_URL)
    asset = Asset("TEST", OWNER)

    print("1. deploying SAC for TEST:<owner> (skipped if it already exists)")
    try:
        sac_id = ContractClient.create_stellar_asset_contract_from_asset(
            asset, OWNER, signer, server, Network.TESTNET_NETWORK_PASSPHRASE
        )
    except Exception as e:
        sac_id = "CAMJJ7TCWSC6Q6WTDGCCKRLC6PFTYGU2NFOG2D4QCOXC2POP7SFLCIMO"
        print(f"  SAC already exists, using known id: {sac_id} ({str(e)[:80]})")
    print(f"  TEST SAC: {sac_id}")

    client = ContractClient(VAULT, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)
    print("2. init vault with TEST SAC (skipped if already initialized)")
    try:
        invoke(client, "init", [scval.to_address(OWNER), scval.to_address(sac_id),
                                scval.to_int128(500_000), scval.to_int128(1_000_000)], signer)
    except Exception as e:
        print(f"  init skipped/failed (likely already initialized): {str(e)[:120]}")
    print("3. SAC transfer: 1.0 TEST owner -> vault")
    sac_client = ContractClient(sac_id, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)
    invoke(sac_client, "transfer", [scval.to_address(OWNER), scval.to_address(VAULT),
                                    scval.to_int128(10_000_000)], signer)

    print("4. add_recipient(merchant) + pay 0.01 TEST")
    invoke(client, "add_recipient", [scval.to_address(MERCHANT)], signer)
    invoke(client, "pay", [scval.to_address(MERCHANT), scval.to_int128(100_000)], signer)

    print("5. balances (smallest units, 7 decimals)")
    for label, addr in (("vault", VAULT), ("merchant", MERCHANT)):
        r = invoke(client, "get_balance", [], signer, read_only=True) if label == "vault" else None
        print(f"  {label}: {r}")
    # merchant balance via SAC balanceOf
    sac = ContractClient(sac_id, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)
    bal = sac.invoke("balance", [scval.to_address(MERCHANT)], source=OWNER, signer=signer)
    bal.simulate()
    print(f"  merchant TEST balance: {bal.result()}")
    print(f"  vault spent today: ", end="")
    r = invoke(client, "get_spent_today", [], signer, read_only=True)
    print(f"  {r}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
