# Demo script — Guard Orbit (2 minutes)

> **Do not record a video from this file without checking the live state
> first.** Run the preflight below. Total target: ~2 minutes of footage.
> The demo is the live website first (a real user creating a vault and
> paying from the new browser), then the one-command replay (good pay → forced
> block → recovery) and the merchant. No narration of code, no terminal
> scrolling.

## Who records what

- **Will (new browser — Windows B Chrome, screen recording):** Shots 1 — the live website:
  one-tap demo login, empty state, create vault, deposit, $1 pay.
  Send the clips to Minju; she assembles with ffmpeg.
- **Minju (VM):** Shots 2–5 — the terminal replay, the merchant buy,
  the dashboard. A DoraHacks YouTube link must be published from Will's
  own account.

## Preflight (before recording)

```sh
# 1. Recreate the venv if the VM restarted:
/tmp/stellar-venv/bin/python --version || \
  (python3 -m venv /tmp/stellar-venv && /tmp/stellar-venv/bin/pip install stellar-sdk)

# 2. Check the vault has headroom for the day (Vault #7: spent_today
#    resets daily; last checked 0 / 20 USDC on 21 Dec 2026 — re-check
#    live, the replay needs 0.02 USDC):
/tmp/stellar-venv/bin/python scripts/testnet-invoke.py \
  CDGSYZ72HPEUFCJH2W7FWUN4K3S4YZXTUG6YZ2NF4YQVRH5FHOQYVVOP get_spent_today
# If headroom is under 0.02 USDC, do NOT record the replay — the script
# aborts anyway. Wait for the next day's reset or use a fresh vault.

# 3. Check the live oracle ages (the RedStone caveat below):
/tmp/stellar-venv/bin/python scripts/guard_data.py --json | python3 -c \
  "import json,sys; d=json.load(sys.stdin); print(d.get('guard'))"

# 4. Check the live website serves the current build:
curl -s https://guardorbit.vercel.app/ | grep -o 'app.js?v=[0-9]*\|auth.js?v=[0-9]*'
# Expect app.js?v=12, auth.js?v=10 (HEAD b2d2e73, 25 Dec 2026).
```

## RedStone staleness caveat — read before recording

The RedStone testnet USDC tick is published irregularly — measured gaps
up to 30,200 s (~8.4 h) — and the guard judges each feed against its own
bound: Reflector 3,600 s (1 h), RedStone 43,200 s (12 h, final). If you
record when a feed is older than its own bound, the good pay will
**correctly fail-closed** — `pay` reverts with `PriceGuardBlocked` /
`stale`, no USDC moves, and the replay preflight aborts. **That is the
guard working, not a bug — but it ruins a take.** If the preflight shows
a stale feed:

- **Best option:** wait for the next RedStone tick (can take most of a day)
  and re-check.
- **Fallback (say it on camera if you use it):** loosen the bound with
  `set_guard_params 3600 86400 200` (24 h), run the demo, then restore
  `set_guard_params 3600 43200 200` — and say out loud that you loosened it and
  why. Never loosen it silently.

## Shots (in order)

### Shot 1 — A new user, on the live website (0:00–0:50, screen recording in the new browser, Will)

On https://guardorbit.vercel.app, in a fresh tab:

1. Tap **"Masuk sebagai demo (test)"** — one tap, no typing. The demo
   account starts empty: "No vault yet", only the create-vault onboarding.
2. Create a vault: connect Freighter (testnet), follow the on-page
   testnet-funds checklist, then the 4 signatures (upload, create, init,
   set_guard), each simulated first.
3. Tap **Deposit** (20 USDC) and approve in Freighter; the balance becomes
   20.00 USDC and Activity shows "Vault funded +20.00 USDC".
4. Add a recipient in the Allowlist section (with a note), then pay **$1**.
   The pay is simulated first and signed in Freighter.

Say: *"This is Guard Orbit — an agent wallet that pays only when the price
check passes. Two oracles, Reflector and RedStone, have to agree, and both
have to be fresh. If either one is missing or stale, the payment is refused.
That is the exact failure behind Exponent's S38 bug, where a missing price
entry skipped the check and a vault minted at a cached price."*

(This flow is already proven live: on 21 Dec 2026 Will created a vault
from his phone, deposited 20 USDC and paid five times — $1, $3, $5, $5,
$5 — all through the guard. The recording re-does it on camera.)

### Shot 2 — Good pay (0:50–1:10, terminal, VM)

```sh
/tmp/stellar-venv/bin/python scripts/demo-replay.py
```

Let it run. The judge should see: preflight passing, then the good pay
settling with a real tx hash on Stellar testnet, and the vault balance
dropping by 0.01 USDC. Say: *"One command. A real 0.01 USDC payment from
the vault, with the price guard checked on-chain first."*

### Shot 3 — Forced block (1:10–1:35, same terminal, same run)

The replay continues automatically: it tightens the guard to
`max_deviation_bps = 0`, so the two live feeds — which differ by ~2 bps —
now disagree beyond the limit, and the pay reverts.

The judge should see: `HostError: Error(Contract, #12)` (`PriceGuardBlocked`)
and the diagnostic `blocked:price` / `deviation` event — and **no tx hash**,
because a revert is never submitted. Say: *"Now I force the guard to block.
The two feeds differ by a fraction of a percent, the limit is zero, and the
payment is refused. No transaction exists — nothing moved. That is
fail-closed."*

### Shot 4 — Recovery pay (1:35–1:50, same terminal, same run)

The replay restores `set_guard_params 3600 43200 200` and pays again. The judge
should see a second real tx hash and the balance verification. Say:
*"Restore the guard, and the wallet pays again. A block is not a brick —
the vault is usable the moment the price is good."*

### Shot 5 — Merchant + audit log (1:50–2:00, browser + dashboard)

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
- **Phone flow fails:** if the demo login or create-vault step fails on
  camera, say what happened and re-take — do not cut around a failure
  without saying so.
