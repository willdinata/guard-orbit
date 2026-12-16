# How to run — Guarded Agent Wallet

## Prerequisites

- Rust 1.91+ (tested with 1.100.0) — make sure `~/.cargo/bin` is on PATH.
- Stellar CLI 30+ (tested with 30.1.0) — `stellar contract build` only.
  The CLI cannot reach the testnet RPC from some networks (egress proxy);
  all on-chain calls below use the Python SDK instead (see below).
- Python 3.12 with `stellar-sdk` 17.0.2: `python3 -m venv /tmp/stellar-venv && /tmp/stellar-venv/bin/pip install stellar-sdk`
- Testnet identities: `guarded-owner`, `guarded-merchant` (Stellar CLI identities in `~/.config/stellar/identity/`). Never commit these files or print their seed phrases.

## Build and test (no network needed after first fetch)

```sh
cargo test          # 21 unit tests: happy path, over-cap, wrong recipient,
                    # over-daily-cap, revoke, day reset, double-init,
                    # expiry (3), cap-raise delay (3), price guard (8)
stellar contract build
```

## Phase 3 price guard (Reflector + RedStone, fail-closed)

`pay` reads the USDC price from two live oracles before any policy check and
blocks (revert + `blocked:price` event) if either feed is missing, stale,
non-positive, or the two disagree beyond the deviation limit. A missing price
blocks — it never skips the check. Full design + live probe results:
`docs/PRICE_GUARD.md`.

```sh
PY=/tmp/stellar-venv/bin/python
$PY scripts/testnet-invoke.py <CONTRACT_ID> set_guard
    # installs Reflector External (SEP-40) + RedStone adapter with defaults:
    # max_staleness 7200s, max_deviation_bps 200. Until set_guard is called,
    # pay is blocked (fail-closed) — there is no "guard off" state that pays.
$PY scripts/testnet-invoke.py <CONTRACT_ID> set_guard_params <MAX_STALENESS_S> <MAX_DEVIATION_BPS>
    # e.g. 7200 0 forces a deviation block (the live feeds differ by ~2 bps);
    # 7200 200 restores the default
$PY scripts/testnet-invoke.py <CONTRACT_ID> get_guard   # feeds + parameters (read-only)
```

Replay the whole Phase 3 testnet proof (deploys a fresh vault, probes the live
feeds, proves one successful pay + a forced deviation block + a recovery pay):

```sh
/tmp/stellar-venv/bin/python scripts/phase3-testnet-proof.py
# Vault #5: CDZU4ZWT73AOFLCCBAFOQEIJKHUQWLQ6L5XM6FBISNY5XGCBTQVCNIPO
# Successful pay tx: f38c3945f9666dd67d564209cd0491bc34b7a5dfca9166272ffe8dac697070c2, ledger 6285280
# Recovery pay tx: c35d337803905b045c091ac7a50a32ca7c5abd8f249ee3cb9ff40d212fe67362, ledger 6285283
# Blocked pay: simulation error HostError: Error(Contract, #12) + blocked:price / deviation event
```

Note: the RedStone testnet USDC tick runs ~80 min old at times. If a demo runs
when it is older than `max_staleness` (7200 s), the pay will (correctly,
fail-closed) block until the next RedStone push — wait for a fresh tick or
loosen `max_staleness` via `set_guard_params` and say so.

## Phase 2 policy (expiry + cap-change delay)

```sh
PY=/tmp/stellar-venv/bin/python
$PY scripts/testnet-invoke.py <CONTRACT_ID> init            # owner, USDC, caps 0.05 / 0.10 USDC, expiry now+365d
$PY scripts/testnet-invoke.py <CONTRACT_ID> set_expiry <UNIX_TS>   # 0 = never expires; takes effect immediately
$PY scripts/testnet-invoke.py <CONTRACT_ID> set_caps <PER_TX> <DAILY>  # lowering is immediate;
    # raising only takes effect after a 24h delay — check with get_pending_caps
$PY scripts/testnet-invoke.py <CONTRACT_ID> get_pending_caps  # pending raise, if any (read-only)
$PY scripts/testnet-invoke.py <CONTRACT_ID> get_config         # shows the caps actually in force
```

Replay the whole Phase 2 testnet proof (deploys a fresh vault, funds it,
proves one successful pay + over-cap / wrong-recipient / raise-delay /
expired reverts):

```sh
/tmp/stellar-venv/bin/python scripts/phase2-testnet-proof.py
# Vault #4: CCDM7LRL2HOSNPBXEHIMJRBRJUSLZPGDALDEJPGE7RSWMFLITAFFIHJY
# Successful pay tx: 19f6729acb5b21706ed759b98276eeab598683cda7ad08c419b380c433ec163e, ledger 6285133
```

Note: if `cargo` fails downloading crates with "transfer too slow", the
project `.cargo/config.toml` already raises the timeouts — just retry.

## Deploy to testnet

```sh
/tmp/stellar-venv/bin/python scripts/deploy-testnet.py
# prints: owner address, RPC health, wasm id, contract id
```

## Initialise + use the vault

```sh
PY=/tmp/stellar-venv/bin/python
$PY scripts/testnet-invoke.py <CONTRACT_ID> init            # owner, USDC, caps 0.05 / 0.10 USDC
$PY scripts/testnet-invoke.py <CONTRACT_ID> add_recipient   # adds the merchant
$PY scripts/testnet-invoke.py <CONTRACT_ID> get_config      # read-only
$PY scripts/testnet-invoke.py <CONTRACT_ID> get_balance     # read-only
$PY scripts/testnet-invoke.py <CONTRACT_ID> pay <RECIPIENT> <AMOUNT>
# AMOUNT is in smallest units (USDC: 7 decimals, so 0.01 USDC = 100000)
```

## Fund with testnet USDC (manual step — Circle faucet is web + reCAPTCHA)

1. Open https://faucet.circle.com, select **Stellar Testnet**, paste the owner address from `scripts/testnet-state.env`, complete the captcha. You get 20 USDC.
2. Transfer USDC owner → vault with the SAC `transfer` (see `scripts/testnet-pay-proof.py` for the pattern — it does the same with the TEST asset).
3. The recipient (merchant) needs a USDC trustline first, or the vault's `pay` fails with SAC error 13 (`TrustlineMissingError`). Add it with a ChangeTrust operation from the merchant key.

## Reproduce the proven payment (TEST asset, fully scripted)

```sh
/tmp/stellar-venv/bin/python scripts/testnet-pay-proof.py
# Deploys the TEST SAC, inits vault #3, funds it, pays 0.01 TEST to the merchant.
# Proven tx: 1558ae474a2e731404522266e5ccfa4c35b830c80964a944b67504b260ba5d46
```
