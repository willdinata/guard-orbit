#!/usr/bin/env python3
"""Poll the live RedStone USDC feed until a fresh tick arrives (age < 6000s).

The Phase 6 proof aborts when the RedStone tick is older than the 7200s
guard bound — the guard correctly fails closed. This polls every 120s
for up to 40 minutes and exits 0 as soon as a fresh tick is seen.
Testnet only, read-only, no secrets.
"""
import sys
import time

sys.path.insert(0, "/home/hatch/workspace/goals/stellar-full-orbit-guarded-agent-wallet/files/guarded-agent-wallet/scripts")
from stellar_sdk import Network, SorobanServer, scval
from stellar_sdk.contract import ContractClient

RPC_URL = "https://soroban-testnet.stellar.org"
REDSTONE_ADAPTER = "CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3"
OWNER = "GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3"


def redstone_age_s() -> int:
    now = int(time.time())
    rs = ContractClient(REDSTONE_ADAPTER, RPC_URL, Network.TESTNET_NETWORK_PASSPHRASE)
    b = rs.invoke("read_price_data_for_feed", [scval.to_string("USDC")], source=OWNER)
    b.simulate()
    ts_ms = None
    for entry in b.result().map.sc_map:
        if entry.key.sym.sc_symbol.decode() == "package_timestamp":
            ts_ms = entry.val.u64.uint64
    return now - ts_ms // 1000


def main() -> int:
    for attempt in range(21):
        try:
            age = redstone_age_s()
        except Exception as e:  # noqa: BLE001 - transient RPC errors, retry
            print(f"[{attempt}] probe error: {e}; retrying", flush=True)
            time.sleep(120)
            continue
        print(f"[{attempt}] RedStone USDC age: {age}s (fresh if < 6000)", flush=True)
        if age < 6000:
            print("FRESH TICK — Phase 6 proof can run now.", flush=True)
            return 0
        if attempt < 20:
            time.sleep(120)
    print("TIMEOUT: no fresh RedStone tick in 40 minutes.", flush=True)
    return 1


if __name__ == "__main__":
    raise SystemExit(main())
