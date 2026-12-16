# Demo script — Guarded Agent Wallet (2 minutes)

> **Do not record a video from this file without checking the live state
> first.** Run the preflight below. Total target: ~2 minutes of footage.
> The demo is the one-command replay plus the dashboard and the merchant;
> no narration of code, no terminal scrolling.

## Preflight (before recording)

```sh
# 1. Recreate the venv if the VM restarted:
/tmp/stellar-venv/bin/python --version || \
  (python3 -m venv /tmp/stellar-venv && /tmp/stellar-venv/bin/pip install stellar-sdk)

# 2. Check the vault has headroom for the day (5 more 0.01 USDC pays fit
#    after the 17 Dec replay, which ended at spent_today 0.05/0.10 USDC —
#    but spent_today resets each day, so re-check live):
/tmp/stellar-venv/bin/python scripts/testnet-invoke.py \
  CDZU4ZWT73AOFLCCBAFOQEIJKHUQWLQ6L5XM6FBISNY5XGCBTQVCNIPO get_spent_today
# If headroom is under 0.02 USDC, do NOT record the replay — the script
# aborts anyway. Wait for the next day's reset or use a fresh vault.

# 3. Check the live oracle ages (the RedStone caveat below):
/tmp/stellar-venv/bin/python scripts/guard_data.py --json | python3 -c \
  "import json,sys; d=json.load(sys.stdin); print(d.get('guard'))"
```

## RedStone staleness caveat — read before recording

The RedStone testnet USDC tick is published roughly every ~80 minutes, and
the guard's `max_staleness` is 7200 s (2 h). If you record when the
RedStone tick is older than 2 h, the good pay will **correctly fail-closed**
— `pay` reverts with `PriceGuardBlocked` / `stale`, no USDC moves, and the
replay preflight aborts. **That is the guard working, not a bug — but it
ruins a take.** If the preflight shows a stale feed:

- **Best option:** wait for the next RedStone tick (usually within the hour)
  and re-check.
- **Fallback (say it on camera if you use it):** loosen the bound with
  `set_guard_params 14400 200` (4 h), run the demo, then restore
  `set_guard_params 7200 200` — and say out loud that you loosened it and
  why. Never loosen it silently.

## Shots (in order)

### Shot 1 — The idea (0:00–0:20, dashboard open)

Show the dashboard at `http://127.0.0.1:8123/index.html` (start it first:
`python3 dashboard/serve.py`). Point at: the vault balance, spent-today
vs the daily cap, the two live oracle prices with their ages, deviation in
bps, and the guard verdict. (At the 17 Dec replay the vault showed 0.95
USDC and spent-today 0.05 / 0.10 USDC — read the live numbers on screen,
don't quote them from memory.)

Say: *"This is an agent wallet that pays only when the price check passes.
Two oracles — Reflector and RedStone — have to agree, and both have to be
fresh. If either one is missing or stale, the payment is refused. That is
the exact failure behind Exponent's S38 bug, where a missing price entry
skipped the check and a vault minted at a cached price."*

### Shot 2 — Good pay (0:20–0:50, terminal)

```sh
/tmp/stellar-venv/bin/python scripts/demo-replay.py
```

Let it run. The judge should see: preflight passing, then the good pay
settling with a real tx hash on Stellar testnet, and the vault balance
dropping by 0.01 USDC. Say: *"One command. A real 0.01 USDC payment from
the vault, with the price guard checked on-chain first."*

### Shot 3 — Forced block (0:50–1:20, same terminal, same run)

The replay continues automatically: it tightens the guard to
`max_deviation_bps = 0`, so the two live feeds — which differ by ~2 bps —
now disagree beyond the limit, and the pay reverts.

The judge should see: `HostError: Error(Contract, #12)` (`PriceGuardBlocked`)
and the diagnostic `blocked:price` / `deviation` event — and **no tx hash**,
because a revert is never submitted. Say: *"Now I force the guard to block.
The two feeds differ by a fraction of a percent, the limit is zero, and the
payment is refused. No transaction exists — nothing moved. That is
fail-closed."*

### Shot 4 — Recovery pay (1:20–1:40, same terminal, same run)

The replay restores `set_guard_params 7200 200` and pays again. The judge
should see a second real tx hash and the balance verification. Say:
*"Restore the guard, and the wallet pays again. A block is not a brick —
the vault is usable the moment the price is good."*

### Shot 5 — Merchant + audit log (1:40–2:00, browser + dashboard)

1. In the browser, `POST /buy` on the merchant (`http://127.0.0.1:8000/`,
   or `python3 scripts/merchant-buy.py`) — the judge should see
   `{"outcome": "settled", "tx_hash": "<64-hex>", "ledger": ...}`.
   Say: *"The same guarded pay, behind a merchant checkout — the buy
   settles through the vault, not around it."*
2. Refresh the dashboard: the audit log now shows all attempts — good,
   blocked, recovery — each with its tx hash or, for the block, an explicit
   `tx_hash: null`. Say: *"Every attempt is logged, including the blocked
   ones. That is the whole demo."*

## If something goes wrong mid-take

- **Replay aborts in preflight:** read its message — it is either the daily
  cap (wait for the next day) or a stale feed (see the caveat above). Do
  not work around it off-camera.
- **Merchant buy returns 402 `PriceGuardBlocked`:** same story — the guard
  blocked a real pay. Show the `reason` and `detail` in the response; it is
  a valid demo of the block, but re-take Shot 5 once the feed is fresh if
  you want a settled buy on camera.
- **Dashboard shows stale data:** re-run `python3 dashboard/serve.py --once`
  — it regenerates from live data.
