#!/usr/bin/env python3
"""Fund Vault #2 with 100 testnet USDC (Stellar TESTNET).

SAC transfer owner -> Vault #2. The vault is uninitialized until Will
completes the website setup step (init + set_guard + add_recipient,
signed by him in Varial Wallet); the funds sit in the vault's SAC balance
and can only move after that. Verifies the vault balance live afterwards.

Testnet only. Secrets are derived in-memory from the CLI identity seed
phrase and are NEVER printed. Only public keys, contract IDs and tx hashes.
"""
import tomllib
from pathlib import Path

from stellar_sdk import Keypair, Network, SorobanServer, scval
from stellar_sdk.contract import ContractClient

RPC_URL = "https://soroban-testnet.stellar.org"
IDENTITY_PATH = Path.home() / ".config" / "stellar" / "identity" / "guarded-owner.toml"
USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"
OWNER = "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3"
VAULT2 = "CBPNHMCBKJ7B4MZER7ZPASNWVCFJZNFFH3MNEME2VXN4XQKIY6YCNC2Z"
FUND_AMOUNT = 1_000_000_000  # 100 USDC


def main() -> int:
    with open(IDENTITY_PATH, "rb") as f:
        signer = Keypair.from_mnemonic_phrase(tomllib.load(f)["seed_phrase"])
    assert signer.public_key == OWNER
    server = SorobanServer(RPC_URL)
    sac = ContractClient(USDC, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)

    def balance(addr):
        r = sac.invoke("balance", [scval.to_address(addr)], source=OWNER, signer=signer)
        r.simulate()
        return r.result()

    print(f"owner USDC before: {balance(OWNER)}")
    print(f"vault #2 USDC before: {balance(VAULT2)}")
    a = sac.invoke("transfer", [scval.to_address(OWNER), scval.to_address(VAULT2),
                                scval.to_int128(FUND_AMOUNT)], source=OWNER, signer=signer)
    result = a.sign_and_submit()
    try:
        tx_hash = a.built_transaction.hash().hex()
    except Exception:
        try:
            tx_hash = a.built_transaction.transaction.hash().hex()
        except Exception:
            tx_hash = "?"
    print(f"fund tx {tx_hash} -> {result}")
    print(f"owner USDC after: {balance(OWNER)}")
    print(f"vault #2 USDC after: {balance(VAULT2)}")
    print(f"VAULT2={VAULT2}")
    print(f"FUND_TX={tx_hash}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
