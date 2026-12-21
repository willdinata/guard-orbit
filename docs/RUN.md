# How to run — Guarded Agent Wallet

## Prerequisites

- Rust **1.100.0** (tested; 1.91+ is the stated minimum, older versions
  untested) and Stellar CLI **30.1.0** (tested; 30+ required).
  Both live under `~/.cargo/bin` on this machine — a fresh shell needs:
  ```sh
  export PATH="$HOME/.cargo/bin:$PATH"
  cargo --version   # 1.100.0
  stellar --version # 30.1.0
  ```
  (Verified: `~/.cargo/bin` does hold `cargo`, `rustc` and `stellar` —
  the PATH export alone is sufficient; no rustup shim juggling needed.)
- Wasm targets, needed by `stellar contract build`:
  ```sh
  rustup target add wasm32v1-none wasm32-unknown-unknown
  ```
- Python 3.12 with `stellar-sdk` 17.0.2, in a venv:
  ```sh
  python3 -m venv /tmp/stellar-venv && /tmp/stellar-venv/bin/pip install stellar-sdk
  ```
  If the VM restarts, `/tmp/stellar-venv` may be gone — recreate it
  **before** running anything below. `dashboard/serve.py` fails loudly
  with the recreate command if the venv is missing instead of silently
  falling back to the system python (which lacks `stellar-sdk`).
- **Disk space:** a full build writes ~2 GB into `target/`. `/tmp` on
  some machines is a small tmpfs (512 MB here) — do not build in `/tmp`.
  If space is tight, point the build elsewhere:
  ```sh
  export CARGO_TARGET_DIR="$HOME/workspace/.clone-fresh-target"
  ```

## What works without testnet identities, what does not

**Works with no identities and no network (after the first crate
fetch):** `cargo test`, `stellar contract build`, the merchant tests,
the dashboard tests, and `dashboard/serve.py --once` (the dashboard
fetches live vault/oracle data, which needs network + the venv, but no
signing identity).

**Needs testnet identities:** every live-pay step — deploy, `init`,
`pay`, the Phase 2/3 proof scripts, `scripts/demo-replay.py`, and the
merchant buy. They sign with the Stellar CLI identity
`guarded-owner` in `~/.config/stellar/identity/guarded-owner.toml`
(and the merchant identity for trustlines). Those files are
deliberately **not** in the repo and are never printed or committed.

To reproduce the live steps with your own identities:
1. Create them on testnet and fund with XLM:
   ```sh
   stellar keys generate guarded-owner --network testnet --fund
   stellar keys generate guarded-merchant --network testnet --fund
   ```
   (Friendbot funds XLM only. For testnet USDC, use the DEX swap in
   `scripts/dex-swap-xlm-usdc.py` — the Circle faucet is web-only,
   reCAPTCHA-gated, and rate-limited to one request per 2 h.)
2. Give the merchant a USDC trustline first, or `pay` fails with SAC
   error 13 (`TrustlineMissingError`) — see
   `scripts/add-usdc-trustlines.py`.
3. **Substitute your own addresses.** The live scripts hardcode the
   demo owner/merchant addresses (`OWNER` / `MERCHANT` constants in
   `scripts/testnet-invoke.py`, `scripts/guard_data.py`,
   `scripts/demo-replay.py`, `scripts/phase2-testnet-proof.py`,
   `scripts/phase3-testnet-proof.py`, `merchant/server.py`, and
   `scripts/testnet-state.env`) and `testnet-invoke.py` asserts the
   signer matches the hardcoded owner. A fresh clone cannot run the
   live steps as-is without editing those constants to your own
   addresses — the offline tests and the build do not need this.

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
    # max_staleness_a 3600s (Reflector), max_staleness_b 43200s (RedStone),
    # max_deviation_bps 200. Until set_guard is called,
    # pay is blocked (fail-closed) — there is no "guard off" state that pays.
$PY scripts/testnet-invoke.py <CONTRACT_ID> set_guard_params <MAX_A> <MAX_B> <MAX_DEVIATION_BPS>
    # e.g. 3600 43200 0 forces a deviation block (the live feeds differ by ~0 bps,
    # so a 0 bps limit blocks); 3600 43200 200 restores the default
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

Note: the RedStone testnet USDC tick is published irregularly — measured
gaps 30,200 s (~8.4 h) and 12,470 s (~3.5 h). Each feed is judged against
its own bound (Reflector 3,600 s, RedStone 43,200 s, final). If a demo runs
when a feed is older than its own bound, the pay will (correctly,
fail-closed) block until the next push — wait for a fresh tick or
loosen that feed's bound via `set_guard_params` and say so. Check first, before
any demo or recording:

```sh
/tmp/stellar-venv/bin/python scripts/guard-health.py
# Exit 0 = PASS (a pay would clear the guard); exit 1 = WOULD BLOCK + reason.
# Shows each feed's price, age, and seconds of freshness left.
# Full guidance: README.md "If the guard blocks"; the dashboard shows the
# same verdict with per-feed status at http://127.0.0.1:8123/index.html.
```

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

## Phase 4: dashboard + audit log + one-command demo replay

All live data — nothing on the dashboard is hardcoded. Vault #7 is reused;
no new vault is deployed.

```sh
# Dashboard: regenerates dashboard/index.html from live data, serves it
python3 dashboard/serve.py                 # http://127.0.0.1:8123/index.html
python3 dashboard/serve.py --once          # regenerate only, no server
python3 dashboard/serve.py --port 8123     # default port is 8123
# Shows: vault balance, spent-today vs daily cap, per-tx cap, allowlist,
# live Reflector + RedStone prices with ages (seconds), deviation in bps,
# max_staleness / max_deviation_bps, guard verdict, and the audit log.
# The RedStone staleness caveat (~80-min ticks) is shown on the page.

# Demo replay (one command; good pay + forced block + recovery pay):
/tmp/stellar-venv/bin/python scripts/demo-replay.py
# Preflight checks spent_today headroom and live oracle ages first and
# aborts rather than exceeding the daily cap or silently loosening the
# guard. Safe to re-run the next day. Receipts land in data/audit.json.
# Needs the guarded-owner identity (see Prerequisites).

# Demo merchant (stdlib only; needs the guarded-owner identity for buys):
python3 merchant/server.py                 # http://127.0.0.1:8000/ (PORT env to change)
curl http://127.0.0.1:8000/status
curl -X POST http://127.0.0.1:8000/buy
python3 scripts/merchant-buy.py            # buy with Horizon verification
# Merchant tests (stdlib unittest, 21 tests, no chain calls):
python3 -m unittest discover -s merchant -v

# Audit log (JSON Lines, one object per line, append-only):
/tmp/stellar-venv/bin/python scripts/audit-log.py list
/tmp/stellar-venv/bin/python scripts/audit-log.py summary
/tmp/stellar-venv/bin/python scripts/audit-log.py seed   # Phase 3 receipts

# Tests (stdlib unittest, 33 tests):
/tmp/stellar-venv/bin/python -m unittest scripts.test_dashboard -v
```

Phase 4 replay receipts (17 Dec 2026 ~02:46 WIB, Vault #5):
good pay `00774f178f02e5f7b17fb6373c01115bffdafafd5617302ef17243501c973a6b`
ledger 6285351; blocked pay = revert `Error(Contract, #12)` +
`blocked:price`/`deviation` event (no tx hash); recovery pay
`0bf371e77a49b2e62c78f63d18b8bbf645c339618198256a5eb48283b16b4592`
ledger 6285357. Balances after: vault 0.95 USDC, spent_today 0.05/0.10 USDC,
merchant 0.07 USDC, owner 2.0 USDC.
