#!/usr/bin/env python3
"""Guarded Agent Wallet dashboard — regenerate from LIVE data and serve it.

    python3 dashboard/serve.py [--port 8123] [--once]

Regenerates dashboard/index.html from live on-chain / Horizon data (vault
balance, today's spend vs daily cap, per-tx cap, allowlist, guard status
with live Reflector + RedStone prices, ages, deviation, and the audit log),
then serves it on localhost and prints the URL. ``--once`` regenerates and
exits without serving.

Stdlib only. Live data comes from scripts/guard_data.py, run with the
stellar venv python (/tmp/stellar-venv/bin/python) if it exists.
"""
import argparse
import html
import json
import subprocess
import sys
from http.server import SimpleHTTPRequestHandler, ThreadingHTTPServer
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DASH_DIR = Path(__file__).resolve().parent
INDEX = DASH_DIR / "index.html"
VENV_PY = Path("/tmp/stellar-venv/bin/python")

CAVEAT = ("Each feed is judged against its own staleness bound (Phase 7): "
          "Reflector ticks every ~5 min and must be under 3600 s (1 h) old; "
          "RedStone testnet USDC ticks are hours apart — cadence measured "
          "17 Dec 2026 (data/redstone-cadence-2026-12-17.log): two tick "
          "transitions, gaps 30,200 s (~8.4 h) and 12,470 s (~3.5 h) — and "
          "must be under 43200 s (12 h) old. The 12 h bound is FINAL "
          "(~43% margin over the longest observed gap). A RedStone price "
          "several hours old is therefore normal and still fresh. If a feed "
          "ever ages past its own bound, the vault correctly fail-closes: "
          "pay blocks until a fresh tick arrives (or the owner loosens that "
          "feed's bound explicitly via set_guard_params and records it). "
          "A stale feed never pays.")


def fetch_live_data() -> dict:
    # Do NOT fall back to sys.executable: the system python lacks
    # stellar-sdk, so a silent fallback would crash inside guard_data.py
    # with an ImportError. Fail loudly with the fix instead.
    if not VENV_PY.exists():
        raise SystemExit(
            "stellar venv python not found at /tmp/stellar-venv/bin/python "
            "(e.g. after a VM restart). Recreate it first:\n"
            "  python3 -m venv /tmp/stellar-venv && "
            "/tmp/stellar-venv/bin/pip install stellar-sdk")
    out = subprocess.run(
        [str(VENV_PY), str(ROOT / "scripts" / "guard_data.py"), "--json"],
        capture_output=True, text=True, timeout=120, check=True)
    return json.loads(out.stdout)


def esc(x) -> str:
    return html.escape("" if x is None else str(x))


def money(units) -> str:
    return f"{units / 10 ** 7:.7f}" if units is not None else "—"


def render(data: dict) -> str:
    v = data["vault"]
    f = data["feeds"]
    gp = data["guard_params"]
    bal = data["balances"]
    spent = v["spent_today"] or 0
    daily = v["daily_cap"] or 0
    pct = (100.0 * spent / daily) if daily else 0.0
    verdict = data.get("guard_verdict")
    verdict_txt = ("PASS — a pay would clear the guard"
                   if verdict is None else f"WOULD BLOCK ({esc(verdict)})")
    verdict_cls = "ok" if verdict is None else "bad"

    def feed_cell(price, age, bound):
        # Per-feed health: fresh/stale/missing + seconds of freshness left.
        # Each feed is judged against ITS OWN bound (Phase 7: Reflector
        # 3600 s, RedStone 43200 s) — a slow RedStone tick is not judged by
        # Reflector's tight bound. A feed with only minutes of margin left
        # is exactly what a judge needs to see, not just PASS.
        if price is None or age is None or bound is None:
            return "<strong class=\"bad\">MISSING — no price</strong>"
        margin = bound - age
        if margin < 0:
            return f"<strong class=\"bad\">STALE — {esc(-margin)} s past its {esc(bound)} s limit</strong>"
        return f"<strong class=\"ok\">FRESH — {esc(margin)} s of freshness left (bound {esc(bound)} s)</strong>"

    bound_a = gp.get("max_staleness_a") or gp.get("max_staleness")
    bound_b = gp.get("max_staleness_b") or gp.get("max_staleness")
    allow = "".join(f"<li><code>{esc(a)}</code></li>" for a in (v["allowlist"] or []))
    rows = ""
    for e in reversed(data.get("audit", [])):
        tx = (f"<a href='https://stellar.expert/explorer/testnet/tx/{esc(e['tx_hash'])}'>"
              f"{esc(e['tx_hash'][:12])}…</a>" if e.get("tx_hash")
              else "<em>no tx hash — revert, never submitted</em>")
        g = e.get("guard") or {}
        rows += ("<tr><td>{ts}</td><td>{ph}</td><td>{kind}</td><td>{amt}</td>"
                 "<td>{out}</td><td>{reason}</td><td>{tx}</td><td>{led}</td>"
                 "<td>{dev}</td><td>{note}</td></tr>\n".format(
                     ts=esc(e.get("timestamp")), ph=esc(e.get("phase")),
                     kind=esc(e.get("kind")), amt=esc(e.get("amount_usdc")),
                     out=esc(e.get("outcome")), reason=esc(e.get("reason") or "—"),
                     tx=tx, led=esc(e.get("ledger") or "—"),
                     dev=esc(g.get("deviation_bps") if g.get("deviation_bps") is not None else "—"),
                     note=esc(e.get("note") or "")))
    return f"""<!DOCTYPE html>
<html lang="en"><head><meta charset="utf-8">
<title>Guarded Agent Wallet — testnet dashboard</title>
<style>
body{{font-family:system-ui,sans-serif;max-width:960px;margin:2em auto;padding:0 1em;color:#111}}
h1{{font-size:1.5em}} h2{{margin-top:1.5em;border-top:1px solid #ccc;padding-top:.5em}}
table{{border-collapse:collapse;width:100%}} td,th{{border:1px solid #ccc;padding:.35em .5em;text-align:left;font-size:.9em;vertical-align:top}}
.ok{{color:#0a7d2c;font-weight:bold}} .bad{{color:#b00020;font-weight:bold}}
.caveat{{background:#fff3cd;border:1px solid #e6c200;padding:.7em 1em;border-radius:6px}}
code{{font-size:.9em}} .muted{{color:#666;font-size:.85em}}
.bar{{background:#eee;height:14px;border-radius:7px;overflow:hidden}}
.bar>div{{background:#0a7d2c;height:100%}}
</style></head><body>
<h1>Guarded Agent Wallet — Stellar testnet dashboard</h1>
<p class="muted">Vault <code>{esc(v["vault"])}</code> · generated {esc(data["generated_at"])} (live data, not hardcoded) · <a href="https://stellar.expert/explorer/testnet/contract/{esc(v["vault"])}">StellarExpert</a></p>

<h2>Vault</h2>
<table>
<tr><th>Owner</th><td><code>{esc(v["owner"])}</code></td></tr>
<tr><th>Token (USDC)</th><td><code>{esc(v["token"])}</code></td></tr>
<tr><th>Vault balance</th><td><strong>{money(v["balance"])} USDC</strong> ({esc(v["balance"])} units)</td></tr>
<tr><th>Spent today</th><td>{money(spent)} / {money(daily)} USDC ({pct:.1f}% of daily cap)</td></tr>
<tr><td colspan="2"><div class="bar"><div style="width:{pct:.1f}%"></div></div></td></tr>
<tr><th>Per-tx cap</th><td>{money(v["per_tx_cap"])} USDC ({esc(v["per_tx_cap"])} units)</td></tr>
<tr><th>Daily cap</th><td>{money(daily)} USDC ({esc(daily)} units)</td></tr>
<tr><th>Expiry</th><td>{esc(v["expiry"])} (unix)</td></tr>
<tr><th>Revoked</th><td>{esc(v["revoked"])}</td></tr>
<tr><th>Allowlist</th><td><ul>{allow}</ul></td></tr>
</table>
<p>Owner USDC (Horizon): <strong>{esc(bal["owner_usdc"])}</strong> · Merchant USDC (Horizon): <strong>{esc(bal["merchant_usdc"])}</strong></p>

<h2>Price guard</h2>
<table>
<tr><th>Feed A — Reflector External</th><td><code>{esc(v["guard"].get("feed_a"))}</code><br>price ${esc(f["reflector_price_usd"])} · ts {esc(f["reflector_ts"])} · age <strong>{esc(f["reflector_age_s"])} s</strong><br>{feed_cell(f["reflector_price_usd"], f["reflector_age_s"], bound_a)}</td></tr>
<tr><th>Feed B — RedStone adapter</th><td><code>{esc(v["guard"].get("feed_b"))}</code><br>price ${esc(f["redstone_price_usd"])} · ts {esc(f["redstone_ts"])} · age <strong>{esc(f["redstone_age_s"])} s</strong><br>{feed_cell(f["redstone_price_usd"], f["redstone_age_s"], bound_b)}</td></tr>
<tr><th>Deviation</th><td><strong>{esc(f["deviation_bps"])} bps</strong> (max {esc(gp["max_deviation_bps"])} bps)</td></tr>
<tr><th>max_staleness (per feed)</th><td>Reflector {esc(bound_a)} s · RedStone {esc(bound_b)} s</td></tr>
<tr><th>Guard verdict now</th><td class="{verdict_cls}">{verdict_txt}</td></tr>
</table>
<p class="caveat"><strong>Staleness caveat:</strong> {esc(CAVEAT)}</p>

<h3>If the guard blocks — what it means and what to do</h3>
<p>A block is the guard working (fail-closed), not a broken demo: the vault
refuses to pay on a missing, stale, or disputed price — the exact failure
behind Exponent's S38 bug. Do <strong>not</strong> work around it silently.</p>
<ol>
<li><strong>Read the reason above</strong> (<code>stale</code> / <code>missing</code> /
<code>deviation</code> / <code>nonpositive</code>) and which feed is stale or missing.</li>
<li><strong>Wait for a fresh tick first.</strong> Reflector ticks every ~5 min;
RedStone testnet USDC ticks are slow — measured gaps up to 30,200 s
(~8.4 h) — so a stale RedStone feed can take most of a day to refresh.
The 43,200 s (12 h) RedStone bound is final (measured 17 Dec 2026).
Re-run <code>python3 dashboard/serve.py --once</code>
(or <code>/tmp/stellar-venv/bin/python scripts/guard-health.py</code>) and check again.</li>
<li><strong>Only if you must demo now:</strong> the owner can loosen the bound
deliberately with <code>set_guard_params 3600 86400 200</code> (RedStone bound
24 h instead of 12 h), run the demo, then restore
<code>set_guard_params 3600 43200 200</code> — and say so on the record.
Trade-off: a wider window accepts older prices, so the guard catches a dead
feed later. Never loosen it silently.</li>
<li><strong>Check the preflight, not the pay:</strong> <code>/tmp/stellar-venv/bin/python scripts/guard-health.py</code>
prints PASS / WOULD BLOCK with the margin left on each feed, exit code 0 / 1.</li>
</ol>

<h2>Audit log <span class="muted">(data/audit.json — JSON Lines, append-only; reverts have no tx hash)</span></h2>
<table><tr><th>Time (UTC)</th><th>Phase</th><th>Kind</th><th>Amount</th><th>Outcome</th><th>Reason</th><th>Tx</th><th>Ledger</th><th>Dev (bps)</th><th>Note</th></tr>
{rows}</table>
<p class="muted">Regenerate: <code>python3 dashboard/serve.py --once</code> · Replay: <code>/tmp/stellar-venv/bin/python scripts/demo-replay.py</code></p>
</body></html>
"""


def regenerate() -> dict:
    data = fetch_live_data()
    INDEX.write_text(render(data))
    return data


def main() -> int:
    ap = argparse.ArgumentParser()
    ap.add_argument("--port", type=int, default=8123)
    ap.add_argument("--once", action="store_true")
    args = ap.parse_args()
    data = regenerate()
    print(f"dashboard regenerated: {INDEX}")
    print(f"vault balance: {money(data['vault']['balance'])} USDC, "
          f"spent today {money(data['vault']['spent_today'])} / "
          f"{money(data['vault']['daily_cap'])} USDC, "
          f"audit entries: {len(data.get('audit', []))}")
    if args.once:
        return 0
    import os
    os.chdir(DASH_DIR)
    srv = ThreadingHTTPServer(("127.0.0.1", args.port), SimpleHTTPRequestHandler)
    print(f"dashboard: http://127.0.0.1:{args.port}/index.html")
    print("press Ctrl-C to stop")
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        print("\nstopped")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
