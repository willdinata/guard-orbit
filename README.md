# Guarded Agent Wallet

A Soroban agent wallet for **Stellar Hacks: Full Orbit** (DoraHacks, 14–29 Dec 2026).
A payment settles **only if the price check also passes — and fails closed when it does not.**

## What it is

An agent wallet that holds testnet USDC in a Soroban vault and pays a demo
merchant 0.01 USDC per purchase — but only after two independent on-chain
checks pass:

1. **Policy** — per-transaction cap (0.05 USDC), daily cap (0.10 USDC),
   recipient allowlist, expiry. The owner can revoke instantly; raising a
   limit takes effect only after a 24-hour delay (lowering is immediate).
2. **Fail-closed price guard** — before any payment, the vault reads the
   USDC/USD price from **two** live oracles, Reflector (SEP-40) and RedStone,
   and blocks the payment if either feed is stale, missing, non-positive, or
   the two disagree by more than 200 bps (2%). Staleness is judged per
   feed, not with one bound for both: Reflector must be under 3,600 s old,
   RedStone under 14,400 s (their testnet push cadences differ by an order
   of magnitude). A missing price entry **blocks the payment — it never
   skips the check.**

Every attempt — allowed, over-cap, wrong recipient, stale price — is recorded
in an append-only audit log (`data/audit.json`) with its transaction hash, so
anyone can replay it.

## How to judge this in 2 minutes

| Criterion (points) | What to look at | Proof |
|---|---|---|
| Working product (30) | Run the one-command demo below, or open the dashboard | Real testnet pays + blocks, tx hashes in the table below |
| Innovation (25) | The fail-closed price guard — no price, no payment | Exponent S38 story below; guard design in [`docs/PRICE_GUARD.md`](docs/PRICE_GUARD.md) |
| Market fit (25) | An agent wallet that cannot spend on a stale price — the failure that loses real money in production agent wallets | Policy + guard + audit log, all enforced on-chain |
| Code quality (20) | `cargo test` + merchant + dashboard tests, all green from a fresh clone | 76/76 tests (see below); clone-fresh verification in [`docs/PROGRESS.md`](docs/PROGRESS.md) |

## Why it matters

This guard targets a real failure mode. In Exponent's S38 bug, a missing
price entry caused the vault to **skip** its NAV-drift checks and mint at a
cached price — the check silently did nothing, and money moved on stale data.
The same class of bug — "no price, so skip the check" — is exactly what this
wallet refuses to do: no price, no payment. The guard is check 0 of `pay`,
before revoked / expiry / policy, and it reverts with
`Error(Contract, #12)` (`PriceGuardBlocked`) plus a `blocked:price` event
naming the reason (`missing`, `stale`, `deviation`, …).

Generic policy wallets already exist for this hackathon. They enforce budgets
and allowlists, but they do not do a fail-closed on-chain oracle check. That
check is this project's contribution.

## One-command demo

```sh
export PATH="$HOME/.cargo/bin:$PATH"   # cargo, rustc, stellar live here
/tmp/stellar-venv/bin/python scripts/demo-replay.py
```

> **Fresh clone?** Read [`docs/RUN.md`](docs/RUN.md) first. The offline
> steps (`cargo test`, `stellar contract build`, merchant + dashboard
> tests) need no identity and no network after the first crate fetch.
> The live steps (deploy, `pay`, demo replay, merchant buy) sign with
> the `guarded-owner` testnet identity, which is deliberately not in
> the repo — RUN.md gives the identity-creation steps and the exact
> address constants you must substitute with your own. A full build
> writes ~2 GB into `target/`; do not build inside a small `/tmp`
> tmpfs — set `CARGO_TARGET_DIR` if space is tight (verified
> 17 Dec 2026, see `docs/PROGRESS.md`).

Reuses vault #5 on Stellar testnet and runs the whole story end to end:
a good 0.01 USDC pay → a forced price-guard block (revert #12 +
`blocked:price`/`deviation` event, no tx hash — a revert is never submitted)
→ guard restored → a recovery pay → Horizon balance verification. Every
attempt is appended to `data/audit.json`. It preflights first and aborts
cleanly instead of exceeding the daily cap or silently loosening the guard.

Full run instructions: [`docs/RUN.md`](docs/RUN.md).
Demo script (2 minutes, shot by shot): [`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md).

```sh
# Also: live dashboard (vault, caps, live oracle prices, guard verdict, audit log)
python3 dashboard/serve.py            # http://127.0.0.1:8123/index.html

# Guard health preflight — run this FIRST: would a pay pass right now?
# Exit 0 = PASS; exit 1 = WOULD BLOCK, with the reason and the margin left
# on each feed. A block here is the guard working, not a broken demo.
/tmp/stellar-venv/bin/python scripts/guard-health.py

# Tests — 76/76 total (cargo 25/25, merchant 21/21, dashboard 30/30)
cargo test
python3 -m unittest discover -s merchant -v
/tmp/stellar-venv/bin/python -m unittest scripts.test_dashboard -v
```

## If the guard blocks

A block means the vault refused to pay on a missing, stale, or disputed
price — fail-closed, by design. Do not work around it silently.

1. **Read the reason** on the dashboard (or `scripts/guard-health.py`):
   `stale` / `missing` / `deviation` / `nonpositive`, and which feed.
   Each feed is judged against its own bound — Reflector 3,600 s (1 h),
   RedStone 14,400 s (4 h) — and the dashboard shows each feed's freshness
   margin, e.g. RedStone at 5,466 s of a 14,400 s bound is fresh with
   8,934 s left.
2. **Wait for a fresh tick first.** Reflector ticks every ~5 min; RedStone
   testnet USDC ticks are slow — one tick was observed live for over 2 hours
   — so a stale RedStone feed can take a few hours to refresh. The exact
   push interval is still being measured (see `docs/PROGRESS.md`); the
   14,400 s RedStone bound is provisional, about 2× the longest interval
   observed so far. Re-run the health check.
3. **Only if you must demo now:** the owner can loosen the RedStone bound
   deliberately with `set_guard_params 3600 28800 200` (8 h), run the demo,
   then restore `set_guard_params 3600 14400 200` — and say so. Trade-off:
   a wider window accepts older prices, so a dead feed is caught later.
   Never loosen it silently.

## Screenshots & video

Real captures of the live testnet dashboard and merchant (17 Dec 2026,
20:21–20:26 UTC), zero USDC spent to make them — no demo replay, no buy.
See [`docs/images/MANIFEST.md`](docs/images/MANIFEST.md) for exact
capture commands and the numbers shown.

![Live dashboard — vault balance, caps, guard status, audit log](docs/images/dashboard.png)

![Price guard status — Reflector fresh, RedStone stale, verdict WOULD BLOCK](docs/images/guard-status.png)

![Demo merchant checkout](docs/images/merchant.png)

**Video:** [`docs/demo/demo-screen-recording.mp4`](docs/demo/demo-screen-recording.mp4)
(103 s, 1280×900, H.264, ~2.5 MB) — a genuine screen recording of the live
dashboard (vault → guard → audit log) and the merchant page, with burned-in
captions and no voiceover. It is **not** the 5-shot replay in
[`docs/DEMO_SCRIPT.md`](docs/DEMO_SCRIPT.md): no live pays were made for
it (the vault had only 0.03 USDC of daily headroom left), so it shows no
good pay / forced block / recovery pay — the captions say so on screen.
What it does show, honestly, is the guard fail-closed live: at capture
time RedStone was 7,827 s old and the verdict was WOULD BLOCK (stale).

Note on the captures: this VM's Chromium blocks all navigation to
`http://127.0.0.1:*`, so the pages were rendered from the live-generated
files over `file://` (dashboard regenerated from live chain/Horizon data
minutes before capture; merchant HTML curled live from the running
server). Both pages are self-contained, so the rendering is identical —
only the address bar shows a file path instead of the localhost URL.
Full detail in the manifest.

## Live on testnet (all verified on Horizon)

| Item | Address / hash |
|---|---|
| Vault #5 (current), `guarded-wallet 0.3.0` | `CDZU4ZWT73AOFLCCBAFOQEIJKHUQWLQ6L5XM6FBISNY5XGCBTQVCNIPO` |
| Testnet USDC | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| Owner | `GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3` |
| Merchant | `GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX` |
| Reflector External feed (SEP-40) | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` |
| RedStone multi-feed adapter | `CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3` |

Key transactions (Stellar testnet):

- Merchant live buy, 0.01 USDC: `ced7ddd3f6c13606f0ebf9dd896c6236e87e5f6b160b85f3400e2fbfaed33d1c`, ledger 6285340
- Good pay (Phase 3): `f38c3945f9666dd67d564209cd0491bc34b7a5dfca9166272ffe8dac697070c2`, ledger 6285280
- Recovery pay (Phase 3): `c35d337803905b045c091ac7a50a32ca7c5abd8f249ee3cb9ff40d212fe67362`, ledger 6285283
- Good pay (Phase 4 replay): `00774f178f02e5f7b17fb6373c01115bffdafafd5617302ef17243501c973a6b`, ledger 6285351
- Recovery pay (Phase 4 replay): `0bf371e77a49b2e62c78f63d18b8bbf645c339618198256a5eb48283b16b4592`, ledger 6285357
- Blocked pays have **no** tx hash — a Soroban revert is never submitted;
  the proof is the simulation error `HostError: Error(Contract, #12)` plus
  the diagnostic `blocked:price` event.

Vault #5 state after the 17 Dec 2026 clone-fresh replay (live-verified):
balance 0.93 USDC, `spent_today` 0.07 / 0.10 USDC, merchant USDC 0.09,
audit log 10 entries. (Note: at the time of writing the RedStone testnet
tick was 7,441 s old — past the 7,200 s bound — so the guard is currently
correctly fail-closed; see "If the guard blocks" above.) Full receipts:
[`docs/PROGRESS.md`](docs/PROGRESS.md).

## Status

- **Phase 1–2 (17 Dec): done.** Hand-rolled vault with policy (caps,
  allowlist, expiry, instant revoke, 24h cap-raise delay). Vault #1 and #4
  proven with real testnet USDC pays.
- **Phase 3 (17 Dec): done.** Fail-closed price guard in `guarded-wallet
  0.3.0` (Reflector + RedStone, defaults `max_staleness` 7200 s,
  `max_deviation_bps` 200). Vault #5 deployed; good pay, forced deviation
  block, and recovery pay all proven on testnet. Design + live probe
  results: [`docs/PRICE_GUARD.md`](docs/PRICE_GUARD.md).
- **Phase 4 (17 Dec): done.** Demo merchant (live buy above), dashboard
  with live oracle prices and guard verdict, append-only audit log
  (10 entries), one-command demo replay. 76/76 tests pass.
- **Phase 7 (17 Dec, in progress): per-feed staleness bounds + upscale.**
  The single 7,200 s bound false-blocked a healthy RedStone tick live
  (7,406 s old while Reflector was 106 s old), so the guard now judges
  each feed against its own bound (Reflector 3,600 s, RedStone 14,400 s)
  and the demo vault is being upscaled to per-tx 5 USDC / daily 20 USDC.
  See [`docs/PROGRESS.md`](docs/PROGRESS.md) — the vault table above
  still describes Vault #5 until the new vault is proven and the docs
  are re-pointed.
- **Next:** smart-account identity layer (see below) and DoraHacks
  submission (draft: [`docs/SUBMISSION_DRAFT.md`](docs/SUBMISSION_DRAFT.md)).

## What is real, what is not

**Real:** every settled payment is a real vault `pay` transaction on Stellar
testnet, signed by the vault owner, with the on-chain price guard, allowlist
and caps all enforced by the contract — and the tx hash, ledger and balances
are verified against Horizon, not asserted by the server. The demo merchant's
`POST /buy` **does** settle through the vault's guarded `pay`
(`merchant/server.py` invokes `pay` via `scripts/testnet-invoke.py`); it does
not bypass the vault.

**Not real x402 / MPP:** the merchant's HTTP layer is a plain `POST /buy`
that triggers the vault pay server-side. It is **not** a spec x402 `402`
flow and **not** an MPP Charge flow, and it does not claim to be. This is
deliberate, not a shortcut: both protocols settle by a **direct Soroban SAC
`transfer` from the payer's own account**, which would bypass this vault
entirely — no `pay()` call, so no price guard, no allowlist, no caps.
Routing the demo through x402/MPP as specified would have silently dropped
every protection the vault exists to provide. Making a real x402/MPP client
pay *through* the vault would need a custom flow (client signs a Soroban
auth entry invoking vault `pay`, facilitator/server broadcasts it) — no such
facilitator or SDK path exists off the shelf. See
[`merchant/README.md`](merchant/README.md).

**Not yet a smart account:** the vault is hand-rolled. OpenZeppelin
`stellar-accounts` v0.8.0 was evaluated first (MIT, last commit 14 Dec
2026 — see [`docs/BASE_DECISION.md`](docs/BASE_DECISION.md)) and **not
adopted** for Phases 2–3: it pins `soroban-sdk 28` (this repo is SDK 30),
it ships no recipient-allowlist or cap-raise-delay policy, and its client
kit does not yet support v0.8.0. The OZ account layer (owner rule + capped
agent rule) remains the planned signing-identity step; the price guard is
custom code either way, since neither library provides it.

**Simplified:** the demo has no buyer authentication — anyone who can reach
the local server can trigger a vault pay (bounded by the vault's caps).
Local testnet demo only; do not expose it publicly.

**RedStone staleness caveat:** the RedStone testnet USDC tick is slow —
one tick was observed live for over 2 hours — so each feed is judged
against its own bound: Reflector 3,600 s, RedStone 14,400 s (Phase 7;
Vault #5 used a single 7,200 s bound for both). The 14,400 s RedStone
bound is provisional, about 2× the longest push interval observed so far,
not a measured interval; cadence sampling is still running. If a demo runs
when a feed is older than its own bound, the vault **correctly fail-closes**:
`pay` reverts with `PriceGuardBlocked` / `stale` and no USDC moves. That is
the guard working, not a bug — wait for a fresh tick, or loosen that feed's
bound via `set_guard_params` and say so. Run `scripts/guard-health.py`
first: it shows each feed's age and freshness margin.

## Layout

- `contracts/guarded_wallet/` — the vault: policy (caps, allowlist, expiry,
  revoke) + payment entry point + fail-closed price guard (check 0 of
  `pay`). The guard lives inside the vault, not a separate contract — see
  [`docs/PRICE_GUARD.md`](docs/PRICE_GUARD.md) for why.
- `merchant/` — demo merchant charging 0.01 USDC per request, settling
  through the vault's guarded `pay`.
- `dashboard/` — live dashboard (stdlib only).
- `scripts/` — testnet deploy / fund / proof / demo-replay scripts.
- `docs/` — progress log with contract IDs and tx hashes, run instructions,
  price-guard design, base decision, submission draft, demo script.
- `data/audit.json` — append-only audit log (JSON Lines).

## Safety

- **Testnet only. Never mainnet, never real funds.**
- No private keys or seed phrases in this repo, in logs, or in commits. Keys
  live outside the repo and are referenced by path only.
- Free only: no payment beyond gas.

## Licence

MIT — see `LICENSE`.
