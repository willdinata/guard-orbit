# Guarded Agent Wallet

A Soroban agent wallet for **Stellar Hacks: Full Orbit** (DoraHacks, 14–29 Dec 2026).

## What it is

An agent wallet where a payment settles **only if the price check also passes, and fails closed when it does not**.

- Soroban vault funded with testnet USDC, with per-transaction cap, daily USD cap, recipient allowlist and expiry. The owner can revoke instantly; raising a limit takes effect after a delay, lowering is immediate.
- **Fail-closed on-chain price guard:** before any payment, the guard reads the price via SEP-40 from Reflector **and** RedStone. It rejects if a feed is stale, missing, or the two disagree beyond a set deviation. A missing price entry **blocks the payment — it never skips the check**.
- Demo merchant: a tiny API charging 0.01 USDC per request. The agent pays, the vault checks policy + price, the payment either settles or is blocked with a visible reason.
- Audit log: every attempt — allowed, over-cap, wrong recipient, stale price — recorded with its transaction hash, so judges can replay it.

## Why this is different

Generic policy wallets already exist for this hackathon (Stellar-Policy-Pay, Soneso `stellar-agent-wallet`). They enforce budgets and allowlists, but they do not do a fail-closed on-chain oracle check.

This guard is the exact failure mode behind Exponent's S38: a missing price entry skipping NAV-drift checks, letting a vault mint at a cached price. The same class of bug — "no price, so skip the check" — is what this wallet refuses to do.

## Status

Day 1–2 (17 Dec): **done, real-USDC funding proven.** Bare vault deployed on Stellar testnet, initialised, allowlisted; real 0.01 USDC payment proven (tx `211c4635…`, ledger 6285001). Vault #1 holds 0.99 USDC, owner holds 4.0 USDC (3.0 after Phase 2 funding — see below).

**Phase 2 (17 Dec, ~02:30 WIB): done.** Policy enforcement landed in `guarded-wallet 0.2.0`: vault expiry + 24h cap-raise delay (lowering is immediate). 13/13 unit tests pass. New vault #4 `CCDM7LRL2HOSNPBXEHIMJRBRJUSLZPGDALDEJPGE7RSWMFLITAFFIHJY` deployed on testnet, funded with 1.0 USDC, successful 0.01 USDC pay proven (tx `19f6729a…`, ledger 6285133), plus revert proofs for over-cap, wrong-recipient, raise-not-yet-effective and expired. See `docs/PROGRESS.md` for all contract IDs and transaction hashes.

**Phase 3 (17 Dec, ~02:55 WIB): done.** Fail-closed price guard landed in `guarded-wallet 0.3.0`: `pay` reads USDC/USD from two live oracles — Reflector External (SEP-40) and the RedStone multi-feed adapter — and blocks (revert + `blocked:price` event) if either feed is missing, stale, non-positive, or the two disagree beyond 200 bps. 21/21 unit tests pass. New vault #5 `CDZU4ZWT73AOFLCCBAFOQEIJKHUQWLQ6L5XM6FBISNY5XGCBTQVCNIPO` deployed on testnet, funded with 1.0 USDC; good-price pay proven (tx `f38c3945…`, ledger 6285280), deviation block proven by simulation (`Error(Contract, #12)` + `blocked:price`/`deviation` event, forced deterministically with `max_deviation_bps = 0`), recovery pay proven (tx `c35d3378…`, ledger 6285283). Design + live probe results: `docs/PRICE_GUARD.md`.

## How to run

Prerequisites: Rust 1.91+ (tested with 1.100.0), Stellar CLI 30+.

```sh
# 1. Build
stellar contract build

# 2. Test
cargo test

# 3. Deploy to testnet (see scripts/deploy-testnet.sh)
./scripts/deploy-testnet.sh
```

Full run instructions: `docs/RUN.md` (to be completed as the build lands).

## Layout

- `contracts/guarded_wallet/` — the vault: policy (caps, allowlist, expiry, revoke) + payment entry point + fail-closed price guard (check 0 of `pay`). The guard lives inside the vault, not a separate contract — see `docs/PRICE_GUARD.md` for why.
- `merchant/` — demo merchant charging 0.01 USDC per request.
- `scripts/` — testnet deploy / fund / demo scripts.
- `docs/` — progress log with contract IDs and tx hashes.

## Safety

- **Testnet only. Never mainnet, never real funds.**
- No private keys or seed phrases in this repo, in logs, or in commits. Keys live outside the repo and are referenced by path only.
- Free only: no payment beyond gas.

## Licence

MIT — see `LICENSE`.
