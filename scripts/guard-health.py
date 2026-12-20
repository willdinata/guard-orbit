#!/usr/bin/env python3
"""Guard health check — would a pay pass the price guard right now?

    /tmp/stellar-venv/bin/python scripts/guard-health.py [--json]

Read-only: probes the live Reflector + RedStone prices and the vault's
guard params, then prints a per-feed verdict with the margin left before
each feed goes stale. Exit code 0 = a pay would pass the guard;
exit code 1 = a pay would block (and the reason is printed).

This is the preflight a judge (or a demo recording) should run first.
A block here is the guard working — fail-closed — not a broken demo.
See README.md "If the guard blocks" for what to do next.
"""
import json
import sys
import time

sys.path.insert(0, str(__file__.rsplit("/", 1)[0]))
from guard_data import feed_status, fetch_dashboard_data  # noqa: E402


def main() -> int:
    as_json = "--json" in sys.argv
    data = fetch_dashboard_data()
    f = data["feeds"]
    gp = data["guard_params"]
    # Per-feed bounds (Phase 7); old vaults store a single max_staleness.
    max_a = gp.get("max_staleness_a") or gp.get("max_staleness")
    max_b = gp.get("max_staleness_b") or gp.get("max_staleness")
    max_dev = gp["max_deviation_bps"]
    verdict = data["guard_verdict"]

    feeds = {}
    for name, age_key, price_key, bound in (
            ("reflector", "reflector_age_s", "reflector_price_usd", max_a),
            ("redstone", "redstone_age_s", "redstone_price_usd", max_b)):
        # Unconfigured guard (no bounds on-chain): feed_status cannot judge
        # an age against None, and the vault blocks every pay anyway.
        status, margin = (("unconfigured", None) if bound is None
                          else feed_status(f.get(age_key), bound))
        feeds[name] = {
            "price_usd": f.get(price_key),
            "age_s": f.get(age_key),
            "bound_s": bound,
            "status": status,
            "margin_s": margin,  # seconds of freshness left; negative if stale
        }

    result = {
        "checked_at_unix": int(time.time()),
        "vault": data["vault"]["vault"],
        "max_staleness_a_s": max_a,
        "max_staleness_b_s": max_b,
        "max_deviation_bps": max_dev,
        "deviation_bps": f.get("deviation_bps"),
        "feeds": feeds,
        # An unconfigured vault blocks every pay (fail-closed), even though
        # fetch_dashboard_data reports no verdict for it — never call it PASS.
        "verdict": ("unconfigured" if max_a is None or max_b is None
                    else verdict),
        "would_pass": (verdict is None and max_a is not None
                       and max_b is not None),
    }
    if as_json:
        print(json.dumps(result, indent=2, default=str))
    else:
        print(f"Guard health — vault {result['vault']}")
        print(f"  params: max_staleness Reflector {max_a}s / RedStone {max_b}s, "
              f"max_deviation {max_dev} bps, deviation {f.get('deviation_bps')} bps")
        for name, info in feeds.items():
            age = info["age_s"]
            age_txt = f"{age}s old" if age is not None else "no price"
            margin = info["margin_s"]
            margin_txt = (f", {margin}s of freshness left (bound {info['bound_s']}s)" if margin is not None and margin >= 0
                          else f", stale by {-margin}s (bound {info['bound_s']}s)" if margin is not None
                          else "")
            print(f"  {name}: ${info['price_usd']} · {age_txt} · "
                  f"{info['status'].upper()}{margin_txt}")
        if verdict is None and max_a is not None and max_b is not None:
            print("  VERDICT: PASS — a pay would clear the guard")
        elif max_a is None or max_b is None:
            print("  VERDICT: WOULD BLOCK (unconfigured) — the guard has no "
                  "feeds/params installed yet; an unconfigured vault cannot "
                  "pay at all. Run set_guard first.")
        else:
            print(f"  VERDICT: WOULD BLOCK ({verdict}) — the guard is "
                  f"fail-closed, not broken. See README 'If the guard blocks'.")
    return 0 if result["would_pass"] else 1


if __name__ == "__main__":
    raise SystemExit(main())
