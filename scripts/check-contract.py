#!/usr/bin/env python3
"""Check whether a contract ID exists on testnet (has a contract-code entry)."""
import sys

from stellar_sdk import SorobanServer, scval
from stellar_sdk.xdr import (
    ContractDataDurability,
    LedgerEntryType,
    LedgerKey,
    LedgerKeyContractData,
    SCValType,
)

RPC_URL = "https://soroban-testnet.stellar.org"

for cid in sys.argv[1:]:
    key = LedgerKey(
        type=LedgerEntryType.CONTRACT_DATA,
        contract_data=LedgerKeyContractData(
            contract=scval.to_address(cid).address,
            key=scval.to_symbol(""),
            durability=ContractDataDurability.PERSISTENT,
        ),
    )
    # The instance entry uses key = LedgerKeyContractInstance; use the
    # simpler route: ask RPC for the contract's WASM via get_contract_info.
    server = SorobanServer(RPC_URL)
    try:
        info = server.get_contract_info(cid)
        print(cid, "EXISTS, wasm:", info.get("wasm_id", "?") if isinstance(info, dict) else info)
    except Exception as e:
        print(cid, "MISSING/ERROR:", str(e)[:200])
