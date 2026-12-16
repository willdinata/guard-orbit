#!/usr/bin/env python3
"""Audit-log CLI for the Guarded Agent Wallet (Phase 4).

Format: JSON Lines — one JSON object per line, append-only, at
data/audit.json. Every payment attempt (good, blocked, recovery) is one
entry; a Soroban revert has tx_hash null because it was never submitted.

Usage:
    python3 scripts/audit-log.py list [--limit N]   # newest first
    python3 scripts/audit-log.py seed              # add the Phase 3 receipts
    python3 scripts/audit-log.py summary           # counts + totals
    python3 scripts/audit-log.py append < entry.json   # append one JSON object

Stdlib only — no stellar-sdk needed.
"""
import json
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
import guard_data  # noqa: E402


def cmd_list(limit=None):
    entries = guard_data.read_entries()
    entries = list(reversed(entries))
    if limit:
        entries = entries[:limit]
    for e in entries:
        tx = e.get("tx_hash") or "(no tx hash — revert, never submitted)"
        print(f"{e.get('timestamp')} [{e.get('phase')}] {e.get('kind'):9s} "
              f"{e.get('amount_usdc')} USDC {e.get('outcome')}"
              f"{' reason=' + e['reason'] if e.get('reason') else ''}"
              f" tx={tx} ledger={e.get('ledger')}")
    return 0


def cmd_summary():
    entries = guard_data.read_entries()
    kinds = {}
    for e in entries:
        kinds[e.get("kind", "?")] = kinds.get(e.get("kind", "?"), 0) + 1
    total_paid = sum(e.get("amount", 0) for e in entries
                     if e.get("outcome") == "success")
    print(f"entries: {len(entries)}")
    for k, v in sorted(kinds.items()):
        print(f"  {k}: {v}")
    print(f"successful paid total: {total_paid} units "
          f"({guard_data.format_usdc(total_paid)} USDC)")
    print(f"file: {guard_data.AUDIT_PATH}")
    return 0


def main() -> int:
    if len(sys.argv) < 2:
        print(__doc__)
        return 2
    cmd = sys.argv[1]
    if cmd == "list":
        limit = None
        if "--limit" in sys.argv:
            limit = int(sys.argv[sys.argv.index("--limit") + 1])
        return cmd_list(limit)
    if cmd == "seed":
        n = guard_data.seed_phase3()
        print(f"seeded {n} Phase 3 entries "
              f"({'already present' if n == 0 else 'added'})")
        return 0
    if cmd == "summary":
        return cmd_summary()
    if cmd == "append":
        entry = json.load(sys.stdin)
        guard_data.append_entry(entry)
        print("appended")
        return 0
    print(f"unknown command: {cmd}", file=sys.stderr)
    return 2


if __name__ == "__main__":
    raise SystemExit(main())
