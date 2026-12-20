# DoraHacks submission — DRAFT (not submitted)

> **Status: draft only.** Do NOT submit, register, push to GitHub, or do KYC
> from this file. The repo is local only; the GitHub push is Will's step.
> Deadline: **29 Dec 2026, 20:00 UTC**. Hackathon: Stellar Hacks: Full Orbit,
> DoraHacks, submissions 14–29 Dec 2026, $10,000 in XLM for the top 10.
> Judging: Working product 30 / Innovation 25 / Market fit 25 / Code quality 20.
> Only work done 14–29 Dec 2026 counts.

## Project title

**Guarded Agent Wallet — a fail-closed agent wallet for Stellar**

## One-line pitch

An agent wallet that pays only when the price check passes — and refuses to
pay when the price is missing, stale, or disputed.

## Description

AI agents that spend money need a wallet that cannot be tricked into paying
on bad data. Guarded Agent Wallet is a Soroban vault on Stellar testnet that
holds testnet USDC and enforces two layers before any payment settles:

- **Policy:** per-transaction cap (0.05 USDC), daily cap (0.10 USDC),
  recipient allowlist, expiry. The owner can revoke instantly; raising a
  limit takes effect only after a 24-hour delay.
- **Fail-closed price guard (the core contribution):** before any payment,
  the vault reads USDC/USD from two live oracles — Reflector (SEP-40) and
  RedStone — and blocks the payment if either feed is stale, missing,
  non-positive, or the two disagree by more than 200 bps. A missing price
  entry blocks the payment; it never skips the check. Each feed has its own
  staleness bound, set from its measured testnet cadence: Reflector 3,600 s
  (ticks every ~5 min), RedStone 14,400 s provisional. RedStone's cadence
  was measured live 17 Dec 2026: two tick transitions observed, gaps
  30,200 s (~8.4 h) and 12,470 s (~3.5 h) — irregular, so the final
  RedStone bound must stay well above the longest observed gap (30,200 s)
  and is still being finalised; Vault #7 (same upscaled caps, fixed guard)
  deploys only once that bound is set. Vault #5 remains the live demo
  vault; Vault #6 is superseded (old single-bound guard).

This targets a real failure mode: in Exponent's S38 bug, a missing price
entry caused a vault to skip its NAV-drift checks and mint at a cached
price. This wallet refuses to do that — no price, no payment.

What is proven live on Stellar testnet (all verified on Horizon):

- Good pays, a forced price-guard block (`Error(Contract, #12)` +
  `blocked:price` event), and recovery pays — via the one-command demo
  replay (`scripts/demo-replay.py`) and a demo merchant whose `POST /buy`
  settles through the vault's guarded `pay` (live buy tx `ced7ddd3…`,
  ledger 6285340).
- A live dashboard showing vault balance, caps, live oracle prices with
  ages, deviation, guard verdict, and an append-only audit log (10 entries).
- 76/76 tests pass (cargo 25/25, merchant 21/21, dashboard 30/30).

Honest limits, stated in the README: the merchant's HTTP layer is a plain
`POST /buy` trigger, not a spec x402/MPP flow — those protocols settle by
direct SAC transfer, which would bypass the vault's guard and caps, so they
were deliberately not routed through. The vault is hand-rolled; OpenZeppelin
`stellar-accounts` was evaluated and not adopted for these phases (SDK
mismatch, no allowlist/cap-delay policies). Testnet only, no real funds.

## Repository

**GitHub URL: _PENDING — repo is local only, not yet on GitHub._**

Do not fabricate a URL. The push to a public GitHub/GitLab/Bitbucket repo is
Will's step; fill the link in here once it exists, then submit.

## Contract IDs and transaction hashes (Stellar testnet)

| Item | Value |
|---|---|
| Vault #5 (current), `guarded-wallet 0.3.0` | `CDZU4ZWT73AOFLCCBAFOQEIJKHUQWLQ6L5XM6FBISNY5XGCBTQVCNIPO` |
| Vault #7 (planned, `guarded-wallet 0.4.0` per-feed guard, upscaled caps per-tx 5 / daily 20 USDC) | _NOT YET DEPLOYED — held until the final RedStone bound is set_ |
| Vault #6 | `CBY6GPCPGJBHETOY3FH66CBJS7ALYJQY4H5HUWRPFUNKSK7J4VS6DJII` — SUPERSEDED, old single-bound guard, do not use as demo vault |
| Testnet USDC | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| Owner | `GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3` |
| Merchant | `GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX` |
| Reflector External feed (SEP-40) | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` |
| RedStone multi-feed adapter | `CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3` |
| Merchant live buy, 0.01 USDC | `ced7ddd3f6c13606f0ebf9dd896c6236e87e5f6b160b85f3400e2fbfaed33d1c`, ledger 6285340 |
| Good pay (Phase 3) | `f38c3945f9666dd67d564209cd0491bc34b7a5dfca9166272ffe8dac697070c2`, ledger 6285280 |
| Recovery pay (Phase 3) | `c35d337803905b045c091ac7a50a32ca7c5abd8f249ee3cb9ff40d212fe67362`, ledger 6285283 |
| Good pay (Phase 4 replay) | `00774f178f02e5f7b17fb6373c01115bffdafafd5617302ef17243501c973a6b`, ledger 6285351 |
| Recovery pay (Phase 4 replay) | `0bf371e77a49b2e62c78f63d18b8bbf645c339618198256a5eb48283b16b4592`, ledger 6285357 |

Blocked pays have no tx hash — a Soroban revert is never submitted. The
proof is the simulation error `HostError: Error(Contract, #12)`
(`PriceGuardBlocked`) plus the diagnostic `blocked:price` event. Full
receipts: `docs/PROGRESS.md`.

## How to run (for judges)

Prerequisites: Rust 1.91+ (tested 1.100.0), Stellar CLI 30+ (build only),
Python 3.12 with `stellar-sdk` 17.0.2
(`python3 -m venv /tmp/stellar-venv && /tmp/stellar-venv/bin/pip install stellar-sdk`).

```sh
cargo test            # 25/25 unit tests (verified live 21 Dec 2026)
stellar contract build

# One-command demo (good pay → forced block → recovery pay, audit-logged):
/tmp/stellar-venv/bin/python scripts/demo-replay.py

# Live dashboard:
python3 dashboard/serve.py            # http://127.0.0.1:8123/index.html

# Demo merchant (settles through the vault's guarded pay):
python3 merchant/server.py            # http://127.0.0.1:8000/
python3 scripts/merchant-buy.py       # POST /buy + Horizon verification
```

Full instructions: `docs/RUN.md`. Demo script: `docs/DEMO_SCRIPT.md`.
Demo video: recorded — `docs/demo/demo-screen-recording.mp4` (103 s screen
recording of the live dashboard + merchant, captions, no voiceover). It is
NOT the 5-shot replay in `docs/DEMO_SCRIPT.md` (no live pays were made for
it — see README "Screenshots & video"); the full replay is the one-command
demo above, with tx hashes in `data/audit.json`.

## Submission requirements checklist

| Requirement | Status | Evidence / note |
|---|---|---|
| Public GitHub/GitLab/Bitbucket repo | **PENDING** | Repo is local only. GitHub push is Will's step; fill the URL in above once pushed. |
| Runs on Stellar testnet/mainnet, with contract IDs and tx hashes | **MET** | Vault #5 on testnet + 5 settled tx hashes above; `docs/PROGRESS.md`. |
| Clear run instructions | **MET** | README one-command demo + `docs/RUN.md` + `docs/DEMO_SCRIPT.md`. |
| Working product | **MET** | Live vault, merchant, dashboard, replay — all proven on testnet 17 Dec 2026. |
| Demo video (optional) | **MET (walkthrough)** | `docs/demo/demo-screen-recording.mp4` — 103 s screen recording of the live dashboard + merchant. Not the 5-shot replay (no live pays made for it); record the full replay from `docs/DEMO_SCRIPT.md` before 29 Dec if a pay/block/recovery take is wanted. |
| Only work done 14–29 Dec 2026 counts | **MET** | All work 17 Dec 2026 (Phases 1–7 + polish + upscale). |
| Testnet only, no real funds | **MET** | Stated in README; no mainnet use anywhere. |

## Before submitting (Will's steps)

1. Push the repo to a public GitHub repo; paste the URL into this draft.
2. Decide on the demo video (optional): record from `docs/DEMO_SCRIPT.md`
   or submit without one.
3. Submit on DoraHacks before **29 Dec 2026, 20:00 UTC** — do not leave it
   to the last hour; the demo replay needs daily-cap headroom on Vault #5
   (0.10 USDC/day, resets daily) — or use Vault #7 once it deploys with
   its 20 USDC daily cap.
