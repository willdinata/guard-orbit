#!/usr/bin/env python3
"""Buy from the demo merchant and verify the payment on Horizon (stdlib only).

Usage:
    python3 scripts/merchant-buy.py [--url http://127.0.0.1:8000] [--amount 100000]

POSTs /buy, prints the JSON response, then — on a settled outcome —
verifies the tx hash on Horizon (ledger + successful) and prints the
merchant's USDC balance before/after. Exits 0 only on a settled, verified buy.
"""
import argparse
import json
import sys
import urllib.request
import urllib.error
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "merchant"))
from server import horizon_transaction, horizon_usdc_balance, MERCHANT  # noqa: E402


def post_buy(url, amount):
    req = urllib.request.Request(
        url.rstrip("/") + "/buy",
        data=json.dumps({"amount": amount}).encode(),
        headers={"Content-Type": "application/json"}, method="POST")
    try:
        with urllib.request.urlopen(req, timeout=240) as resp:
            return resp.status, json.load(resp)
    except urllib.error.HTTPError as e:
        return e.code, json.load(e)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--url", default="http://127.0.0.1:8000")
    ap.add_argument("--amount", type=int, default=100000)
    args = ap.parse_args()

    before = horizon_usdc_balance(MERCHANT)
    print(f"merchant USDC balance before: {before}")
    status, payload = post_buy(args.url, args.amount)
    print(f"HTTP {status}")
    print(json.dumps(payload, indent=2))
    if payload.get("outcome") != "settled" or not payload.get("tx_hash"):
        print("Buy did NOT settle.")
        return 1
    ledger, successful = horizon_transaction(payload["tx_hash"])
    print(f"Horizon verification: ledger={ledger} successful={successful}")
    after = horizon_usdc_balance(MERCHANT)
    print(f"merchant USDC balance after: {after}")
    if not successful:
        print("Horizon says the tx was not successful.")
        return 1
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
