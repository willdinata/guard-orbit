#!/usr/bin/env python3
"""Phase 6a — set up the upscaled vault (Stellar TESTNET), no pay yet.

Deploys Vault #6 from the current contract code, inits it with the
upscaled caps (per-tx 5 USDC, daily 20 USDC, expiry now+365d), installs
the live guard (Reflector External SEP-40 + RedStone adapter, defaults
7200s / 200bps), allowlists the merchant, and funds it with 100 testnet
USDC from the owner.

Deliberately does NOT pay: a pay is guard-gated and the live RedStone
USDC tick is currently stale (age > 7200s), so the guard would correctly
fail-closed. The pays run separately in scripts/phase6-pay-proof.py once
a fresh tick arrives (see scripts/wait-redstone-fresh.py). Splitting the
setup from the pays is not a shortcut — the guard-gated steps still wait
for fresh oracle data.

Testnet only. Secrets are derived in-memory from the CLI identity seed
phrase and are NEVER printed. Only public keys, contract IDs and tx hashes.
"""
import time
import tomllib
from pathlib import Path

from stellar_sdk import Keypair, Network, SorobanServer, scval
from stellar_sdk.contract import ContractClient

RPC_URL = "https://soroban-testnet.stellar.org"
WASM_PATH = Path(__file__).resolve().parent.parent / "target" / "wasm32v1-none" / "release" / "guarded_wallet.wasm"
IDENTITY_PATH = Path.home() / ".config" / "stellar" / "identity" / "guarded-owner.toml"
USDC = "CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA"
OWNER = "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3"
MERCHANT = "GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX"
REFLECTOR_EXT = "CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63"
REDSTONE_ADAPTER = "CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3"

PER_TX_CAP = 50_000_000    # 5 USDC
DAILY_CAP = 200_000_000    # 20 USDC
FUND_AMOUNT = 1_000_000_000  # 100 USDC


def signer_from_identity() -> Keypair:
    with open(IDENTITY_PATH, "rb") as f:
        return Keypair.from_mnemonic_phrase(tomllib.load(f)["seed_phrase"])


def tx_hash_of(assembled) -> str:
    try:
        return assembled.built_transaction.hash().hex()
    except Exception:
        try:
            return assembled.built_transaction.transaction.hash().hex()
        except Exception:
            return "?"


def invoke(client, fn, params, signer, read_only=False):
    assembled = client.invoke(fn, params, source=OWNER, signer=signer)
    if read_only:
        assembled.simulate()
        return assembled.result()
    result = assembled.sign_and_submit()
    print(f"  {fn}: tx {tx_hash_of(assembled)} -> {result}")
    return result


def balance_of(sac_client, addr, signer) -> int:
    r = sac_client.invoke("balance", [scval.to_address(addr)], source=OWNER, signer=signer)
    r.simulate()
    return r.result()


def main() -> int:
    signer = signer_from_identity()
    assert signer.public_key == OWNER
    server = SorobanServer(RPC_URL)
    print(f"rpc health: {server.get_health().status}")

    print("1. deploy new Phase 6 vault")
    wasm = WASM_PATH.read_bytes()
    wasm_id = ContractClient.upload_contract_wasm(
        wasm, signer.public_key, signer, server, Network.TESTNET_NETWORK_PASSPHRASE
    )
    print(f"  wasm id: {wasm_id.hex()}")
    vault_id = ContractClient.create_contract(
        wasm_id, signer.public_key, signer, server, None, None,
        Network.TESTNET_NETWORK_PASSPHRASE,
    )
    print(f"  VAULT #6 (Phase 6, upscaled): {vault_id}")

    sac = ContractClient(USDC, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)
    vault = ContractClient(vault_id, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)

    print("2. balances before")
    print(f"  owner USDC: {balance_of(sac, OWNER, signer)}")
    print(f"  vault USDC: {balance_of(sac, vault_id, signer)}")
    print(f"  merchant USDC: {balance_of(sac, MERCHANT, signer)}")

    print("3. init (caps 50,000,000 / 200,000,000 = 5 / 20 USDC, expiry now+365d)")
    expiry = int(time.time()) + 365 * 86400
    invoke(vault, "init", [scval.to_address(OWNER), scval.to_address(USDC),
                           scval.to_int128(PER_TX_CAP), scval.to_int128(DAILY_CAP),
                           scval.to_uint64(expiry)], signer)
    print(f"  expiry: {expiry}")
    print("4. set_guard (Reflector EXT + RedStone adapter, defaults 7200s / 200bps)")
    invoke(vault, "set_guard", [scval.to_address(REFLECTOR_EXT),
                                scval.to_address(REDSTONE_ADAPTER)], signer)
    print(f"  guard config: {invoke(vault, 'get_guard', [], signer, read_only=True)}")
    print(f"  version: {invoke(vault, 'version', [], signer, read_only=True)}")
    print(f"  config: {invoke(vault, 'get_config', [], signer, read_only=True)}")
    print("5. add_recipient (merchant)")
    invoke(vault, "add_recipient", [scval.to_address(MERCHANT)], signer)
    print(f"  allowlist: {invoke(vault, 'get_allowlist', [], signer, read_only=True)}")

    print("6. fund vault: SAC transfer 100 USDC owner -> vault")
    invoke(sac, "transfer", [scval.to_address(OWNER), scval.to_address(vault_id),
                             scval.to_int128(FUND_AMOUNT)], signer)

    print("7. balances after (smallest units, 7 decimals)")
    print(f"  owner USDC: {balance_of(sac, OWNER, signer)}")
    print(f"  vault USDC: {balance_of(sac, vault_id, signer)}")
    print(f"  merchant USDC: {balance_of(sac, MERCHANT, signer)}")
    print(f"\nVAULT #6: {vault_id}")
    print("NOTE: no pay attempted — pays wait for a fresh RedStone tick "
          "(scripts/phase6-pay-proof.py).")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
