#!/usr/bin/env python3
"""Deploy Vault #2 — a SECOND guarded-wallet vault, owned by Will's own
Varial Wallet address (Stellar TESTNET).

IMPORTANT ownership fact (read the contract first): `init(owner, ...)`
takes an arbitrary owner address BUT calls `owner.require_auth()`. So a
vault owned by Will can ONLY be initialized by Will himself, signing in
Varial Wallet. The deployer (guarded-owner) CANNOT init it for him. This script
therefore deploys the contract ONLY — it stays uninitialized until Will
completes "Set up this vault" on the website (init + set_guard +
add_recipient, all signed by him). Funding (100 USDC) happens separately
after deploy; the funds sit in the vault's SAC balance and can only move
once Will has initialized it.

Same wasm as Vault #7 (guarded-wallet 0.4.0, sha256 909dd437...61ea),
same intended config once Will initializes it: caps per-tx 5 / daily 20
USDC, guard Reflector 3600s / RedStone 43200s / 200 bps, allowlist =
merchant only.

Testnet only. Secrets are derived in-memory from the CLI identity seed
phrase and are NEVER printed. Only public keys, contract IDs and tx hashes.
"""
import tomllib
from pathlib import Path

from stellar_sdk import Keypair, Network, SorobanServer
from stellar_sdk.contract import ContractClient

RPC_URL = "https://soroban-testnet.stellar.org"
WASM_PATH = Path(__file__).resolve().parent.parent / "target" / "wasm32v1-none" / "release" / "guarded_wallet.wasm"
IDENTITY_PATH = Path.home() / ".config" / "stellar" / "identity" / "guarded-owner.toml"
DEPLOYER = "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3"
WILL = "GCN4SXRJCY5BXW43TVT3I7RR5X4JJ34VO6UBTW5NJAXLK4FTOY2I6SLZ"


def main() -> int:
    with open(IDENTITY_PATH, "rb") as f:
        signer = Keypair.from_mnemonic_phrase(tomllib.load(f)["seed_phrase"])
    assert signer.public_key == DEPLOYER
    server = SorobanServer(RPC_URL)
    print(f"rpc health: {server.get_health().status}")

    print("deploy Vault #2 contract (guarded-wallet 0.4.0, same wasm as Vault #7)")
    wasm = WASM_PATH.read_bytes()
    wasm_id = ContractClient.upload_contract_wasm(
        wasm, signer.public_key, signer, server, Network.TESTNET_NETWORK_PASSPHRASE
    )
    print(f"  wasm id: {wasm_id.hex()}")
    vault_id = ContractClient.create_contract(
        wasm_id, signer.public_key, signer, server, None, None,
        Network.TESTNET_NETWORK_PASSPHRASE,
    )
    print(f"VAULT #2 (uninitialized, owner-to-be {WILL}): {vault_id}")
    print("NEXT: fund it with 100 USDC (separate step), then Will initializes")
    print("it on the website (init + set_guard + add_recipient, signed by him")
    print("in Varial Wallet). The funds sit in the vault's SAC balance and can")
    print("only move once he has initialized it.")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
