# Progress log — Guarded Agent Wallet

## 17 Dec 2026 (Day 1–2) — DONE, except real-USDC funding (see blocker)

- Repo scaffolded at `workspace/goals/stellar-full-orbit-guarded-agent-wallet/files/guarded-agent-wallet/` (README, LICENSE MIT, .gitignore, workspace Cargo.toml, git init + first commit).
- Toolchain: Rust 1.100.0 (already installed, was off PATH — added `~/.cargo/bin`), Stellar CLI **30.1.0** installed from the official GitHub release, wasm32-unknown-unknown + wasm32v1-none targets added. `stellar contract build` works.
- Base decision: OpenZeppelin `stellar-accounts` v0.8.0, MIT, last commit 14 Dec 2026 — see `docs/BASE_DECISION.md`. Bare vault (Day 1–2) is a hand-rolled minimal vault by design; OZ account layer lands Days 19–21.
- Bare vault contract (`contracts/guarded_wallet`): init, allowlist add/remove, revoke, pay with per-tx + daily caps, audit events. **7/7 unit tests pass** (`cargo test`).
- **Tooling workaround (important):** the Stellar CLI's HTTP client cannot reach soroban-testnet.stellar.org from this VM (egress proxy; instant "client error (Connect)", tried twice, also with explicit --rpc-url). Python `stellar-sdk` 17.0.2 (venv `/tmp/stellar-venv`) honours the proxy env vars and works — all deploys/invokes below went through `scripts/deploy-testnet.py` / `scripts/testnet-invoke.py`. Same wasm, same network.
- Friendbot XLM funding works via direct curl (the CLI `--fund` flag failed once, transient).

### Testnet receipts (all verified on Horizon testnet)

Owner (all three identities are testnet-only, keys in `~/.config/stellar/identity/`):
- Owner `guarded-owner`: `GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3` — 10,000 XLM, funded by Friendbot tx `154b86768232a7b7f220a145fc7f3d595da226c5515dbffdf767ee0603453d82`
- Merchant `guarded-merchant`: `GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX` — funded by Friendbot tx `6a3c46e928f1…`, TEST trustline tx `4159931ff32e9664fad877012e80c80f50e51ecc0b0fbabd5cce53f2d7e0f0c7`
- Funder `guarded-funder`: `GD47UNMV4XGCK7AZ2Y6AXTADPUDKRRJCK62QJ5D3KIUAXXJSEOALIIDT` (unused after the Friendbot USDC route failed, see below)

Vault #1 — **the real USDC vault** (token = testnet USDC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`):
- Contract ID: `CDKCOJ7KBUUZDQPMWDTWCG5LS3NM7H5SQJCE4UHWPISSO2T5YP6Q3VVP`
- Wasm id: `3b131b34d31d316c84d53497a0033eb89d329f9d081ff1c9a87e05de2c94ae1b`
- Deploy: upload `9bf63caa5fe30dc3d2429766a81abc6e6ceea2b69b170c48ce6bdc530c3e1867`, create `fdbd40073c8ba0915435118cf9e16af8687d32405a59564b0c1b048632c7c70f`
- Init (owner, USDC, per-tx cap 500,000 = 0.05 USDC, daily cap 1,000,000 = 0.10 USDC): `441eba015f550f4c2f17b1a99d564cfa1c66ad84c8c0473ff980322e620084cd`
- Add recipient (merchant): `8677b73f4789b192be98da0a054e7c1d3fe733891ff6aa25247c3d18769835a7`
- Verified on-chain via get_config: owner + caps + revoked=false + USDC token all as set; get_allowlist contains the merchant; get_balance = 0 (unfunded — see blocker).

Vault #2 — second USDC instance (spare, same wasm):
- Contract ID: `CD466SEWJAY6Z2Y66DIILSQBDTQAHKARIQJ2O56WZJGEPBM35DWPW2NK`
- Init tx: `801c02bb24f3e665a7445e5aed7b56a49ad15ffa4d7fe47599b9fa49907b8f97`

Vault #3 — TEST-asset proof vehicle (token = self-issued TEST SAC `CAMJJ7TCWSC6Q6WTDGCCKRLC6PFTYGU2NFOG2D4QCOXC2POP7SFLCIMO`):
- Contract ID: `CCKAEUDT6ELZMQ225Q2QMQKBJPJ2CQAMV54S7FFRKSP2YEUK67CPKONL`
- SAC deploy tx: `3ac223bfbe2feac1701176f6f8d9f669f1195fa0da328857b8f167af9d6b8722`
- Init tx: `769a3031110723b2b7e27fcc485e7bc1781b4d0f9836fbcae5da0360d1f30837`
- Funding (SAC transfer 1.0 TEST owner → vault): `35544b30c66216184c4af4f78d5991d82884f54a9e0e063233f0ab861525a869`
- Add recipient tx: `3301410b67497ac76e595c92ced3e3fcdeb30e037109860464ad31d8d6164174`
- **PAY 0.01 TEST (100,000 units) vault → merchant: `1558ae474a2e731404522266e5ccfa4c35b830c80964a944b67504b260ba5d46`, ledger 6284892, successful. Merchant balance verified on Horizon: 0.0100000 TEST. Vault spent_today = 100,000.**

### Lessons learned today (real bugs, fixed)

1. **crates.io is throttled from this VM** (~2.4 KB/s, cargo's 30 s low-speed abort killed the first `cargo test`). Fix: project `.cargo/config.toml` with `low-speed-limit = 1` and `timeout = 600`, plus `CARGO_NET_RETRY=10`. Retry then succeeded.
2. **SAC error #13 = TrustlineMissingError.** The first `pay` simulation failed because the merchant (classic account) had no trustline for the asset. Fix: fund the merchant with Friendbot, add the trustline (ChangeTrust), then pay works. **The real USDC demo will need a USDC trustline on the merchant too.**
3. **XLM SAC init fails reproducibly** with `MissingValue` in simulation (tried on two fresh vaults), while USDC SAC init works on the same code. The XLM SAC contract exists on testnet (verified), so the cause is unconfirmed — possibly an archived/evicted entry. Not blocking: the real vault uses USDC, and the pay path was proven with TEST instead. Flagged for Day 3 investigation if XLM is ever needed.

### BLOCKER — real 0.01 USDC payment (needs a browser step)

Vault #1 is deployed, initialised and allowlisted, but holds 0 USDC. Getting testnet USDC is **web-only**:
- Circle faucet https://faucet.circle.com — select **Stellar Testnet**, paste owner address `GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3`, complete the reCAPTCHA. 20 USDC per request. No public API (the Circle API faucet needs a mainnet-upgraded key).
- Tried first: Friendbot `?addr=…&asset=USDC:GBBD47…` — returned "account already funded" for the funded owner, and for a fresh account it created the account with XLM only, no USDC. Dead end, twice.
- Once the owner holds testnet USDC, the remaining steps are scripted and take ~2 minutes: SAC transfer USDC owner → vault #1, then `pay` 0.01 USDC to the merchant (who will also need a USDC trustline first — same ChangeTrust flow as TEST, already proven).

### 17 Dec 2026, ~02:05 WIB — DIAGNOSIS CONFIRMED + TRUSTLINES FIXED, faucet re-request still needed

- **Diagnosis (verified on Horizon):** owner `GAFT…UA4SJ3` had `subentry_count: 0` and only an XLM balance — **no trustline at all**. Merchant had only the TEST trustline. Owner payment history shows NO USDC payment ever arrived (last records are the TEST invoke_host_function txs). So the first Circle faucet payment (20 USDC, "Tokens sent") could not be received — a Stellar payment to an account without a trustline for the asset fails / is never sent. No tx hash exists for it; it was lost, not delayed.
- **Fix (done, testnet only):** `scripts/add-usdc-trustlines.py` — ChangeTrust USDC:GBBD47… limit 100,000 for both accounts.
  - Owner: tx `d70985345267d51dbb971c3f032240ee60c961fd14619941a5b458774f2e4b4f`, ledger 6284948.
  - Merchant: tx `28a7bc04c8231abe7f8cd949d4d0eb5aee78c8cf954e069275badca4c4f27f0c`, ledger 6284949.
  - Horizon verified after: owner USDC balance 0.0000000 (trustline present), merchant USDC 0.0000000 + TEST 0.0100000.
- **Friendbot USDC re-tried once (genuine attempt #2):** `?addr=…&asset=USDC:GBBD47…` returned `"successful": true`, hash `3d72d833de85713aea0c1c7d63c2f61bf9d7ccd8b7b8dff9125319bf7e00d5f6` — but the tx is a plain 10,000 XLM payment (owner XLM 9997.5 → 19997.5, USDC still 0). Friendbot ignores the asset parameter. Dead end, third confirmation.
- **Flow ready:** `scripts/testnet-usdc-pay.py` (new, compiles, vault re-verified: owner + caps 500,000/1,000,000 + revoked=false + USDC token, balance 0). One command does: SAC transfer 1.0 USDC owner → vault #1, then vault `pay` 0.01 USDC → merchant, then balance verification.
- **Next step (needs a browser task):** re-request 20 testnet USDC from the Circle faucet now that the trustline exists, then run `scripts/testnet-usdc-pay.py`. Do NOT bypass reCAPTCHA; do not invent a tx hash.

### 17 Dec 2026, ~02:16 WIB — DEX SWAP WORKED, REAL 0.01 USDC PAYMENT DONE (blocker closed, no faucet needed)

Circle faucet re-request failed with "Limit exceeded — We'll have more test tokens available in 2 hours" (retry ~04:15 WIB 18 Dec). Instead, the testnet DEX was used — do NOT retry the faucet; this route is cheaper and repeatable.

- **DEX liquidity (verified live):** XLM/USDC order book, best ask ~0.1094 XLM/USDC, next ~0.1188, deep book. Strict-receive path for 5 USDC quoted 2.1678226 XLM.
- **Swap:** `scripts/dex-swap-xlm-usdc.py` (new) — PathPaymentStrictReceive, 5 USDC, send_max 10 XLM, owner → owner. Tx `5307858be0d2b30f62e82d1aa27f2478095b5255b659ab6764ee87e958d44863`, ledger 6284994, successful. Owner USDC 0 → 5.0000000; XLM 19,997.5051694 → 19,995.3372951 (cost 2.1678743 XLM incl. fee). Note: actual cost matched the strict-receive quote, not the visible asks — the path finder used a different route; send_max 10 XLM is a safe cap.
- **Real USDC pay:** `scripts/testnet-usdc-pay.py` ran clean.
  - SAC transfer 1.0 USDC owner → vault #1: tx `c7c7aecd44aceb6e78fcd69ff837ba1a85a12d3bbb49d3e951282ae3423c7461`
  - Vault pay 0.01 USDC (100,000 units) vault → merchant: tx `211c4635ddabde6c7e31100e46b68a94ac5730db254def62187511eaf2a1c30b`, ledger 6285001, successful (verified on Horizon).
  - Balances after: owner USDC 4.0000000, vault USDC 0.9900000, merchant USDC 0.0100000 (Horizon-verified), vault spent_today = 100,000.
- **Day 1–2 funding is now fully proven with real testnet USDC.** Remaining owner balance 4.0 USDC is enough for further demo runs; if more is needed, re-run the DEX swap (no faucet wait) or retry Circle at ~04:15 WIB 18 Dec.
- One script bug fixed en route: `load_account` returns an Account without `.balances` — `dex-swap-xlm-usdc.py` now reads balances via the accounts endpoint.

## 17 Dec 2026, ~02:30 WIB — Phase 2 DONE: expiry + 24h cap-raise delay

### OZ decision (evidence first, one genuine attempt)

- Fetched `stellar-accounts =0.8.0` from crates.io, extracted and read the source. Licence MIT confirmed in crate metadata.
- **Not adopted for Phase 2:** the crate pins `soroban-sdk 28.0.0` (repo is SDK 30 / CLI 30.1.0); it is a full smart-account framework, not an embeddable policy library; its only policies are simple/weighted threshold + spending limit — **no recipient-allowlist policy and no cap-raise-delay policy** in 0.8.0, and expiry exists only as a rule `valid_until` ledger. Both Phase 2 policies would still be custom code, plus hand-rolled client signing (smart-account-kit still lacks v0.8.0 support). Decision recorded in `docs/BASE_DECISION.md`. Hand-rolled vault extended instead.

### Contract changes (`guarded-wallet 0.2.0 phase-2-policy`)

- `Config` gains `expiry: u64` (0 = never expires). `init` takes an expiry param; new `set_expiry` (owner-only, immediate — shortening and lengthening alike, so a compromised agent is cut off at once).
- New `set_caps(per_tx_cap, daily_cap)` (owner-only): lowering applies immediately; raising records a `PendingCaps { per_tx_cap?, daily_cap?, effective_at }` that takes effect after `CAP_CHANGE_DELAY = 86400` (24h). `pay` uses the currently-effective cap only, promoting a due raise first. A later lower cancels a pending raise for that cap; a later raise replaces the pending value and restarts the delay. New view `get_pending_caps`; `get_config` reports the effective caps.
- New errors: `Expired = 10`, `BadCap = 11`. `pay` now emits `blocked:revoked` (was missing) and `blocked:expired` before reverting; existing `blocked:recipient` / `blocked:per_tx_cap` / `blocked:daily_cap` and `paid` events unchanged.
- Price-guard seam: `pay` documents the guard as check 0 (lands 22–24 Dec, Phase 3); until then `pay` is policy-only.
- **Unit tests: 13/13 pass** (`cargo test`) — the original 7 plus: pay-before-expiry-ok / after-expiry-reverts, init-with-past-expiry blocks pay, set_expiry-to-past blocks immediately, raise-cap-not-effective-before-delay (incl. 1s-before check), lower-cap-immediate, lower-cancels-pending-raise + daily-raise-waits.

### Testnet receipts — Vault #4 (Phase 2, NEW instance, same caps)

- Contract ID: `CCDM7LRL2HOSNPBXEHIMJRBRJUSLZPGDALDEJPGE7RSWMFLITAFFIHJY`
- Wasm id: `491b4406afcd8d37bb8fb515d22a0b4e35a2a98313cf320ffbc79fa852710098`
- Init (owner, USDC, per-tx 500,000, daily 1,000,000, expiry 1828985300 = now+365d): `367ecaad00db48d8da4d42bad7ac479989408a701f320d8ebcaa4fe919a7b077`, ledger 6285130
- Add recipient (merchant): `246d54764a90c46861d39675832fdec7526c5aeefdb4f1687a25a1ac6ff96991`, ledger 6285131
- Fund (SAC transfer 1.0 USDC owner → vault #4): `0b39b56d668b83e83a5b54946e5185d907f88912b76ee0dfffa9a1d6dafe8f36`, ledger 6285132
- **SUCCESSFUL pay 0.01 USDC (100,000) vault → merchant: `19f6729acb5b21706ed759b98276eeab598683cda7ad08c419b380c433ec163e`, ledger 6285133, successful (Horizon-verified).**
- `set_caps` raise per-tx 500,000 → 800,000: `796805b2e8298987b10ff6bf0997381f98ed9c244e8e69fc67e9e7bfd68cb7aa`, ledger 6285134. `get_pending_caps` then showed per_tx_cap 800,000, effective_at 1797535724 (now+86400).
- `set_caps` lower back to 500,000 (cancels the pending raise): `d50f856fde99a17703e92b1b562672d6e0cc66c57fd3402f97bfb8dee4317aa6`, ledger 6285135. Pending caps cleared after.
- `set_expiry(1)` (past): `33551d319fbe8dc1cf7f7d9e6a5ac67649ea877c557da9a8ba5ef742b6f4bc6a`, ledger 6285136. Restore `set_expiry(1828985300)`: `12c89784c3d6624295cdd1da7643d2824b19c5788e998b420ea9b77c3c9f25e3`, ledger 6285137.
- Extra expiry-event check (same vault, after the proof run): `set_expiry(1)` tx `713c8e85bd08ec29d1bb3d456a7cfe71443f5bdc0ac55ac5c6b5d551034e915f`, ledger 6285147; restore tx `3269e2d7af8e6cf4fb060959b1c2c805d029e84be88d15f4b79077baf34a98ed`, ledger 6285149.

### Revert proofs (failed simulation — Soroban reverts are not submitted, so no tx hash exists for a revert; the simulation error + diagnostic `blocked:*` event is the replayable proof)

- Over per-tx cap (600,000 > 500,000): `HostError: Error(Contract, #6)` (= OverPerTxCap), diagnostic event contains `blocked` + `per_tx_cap`.
- Wrong recipient (funder address, not allowlisted): `HostError: Error(Contract, #5)` (= RecipientNotAllowed), diagnostic event contains `blocked` + `recipient`.
- Raise not yet effective (600,000 pay after the 800,000 raise, before effective_at): `HostError: Error(Contract, #6)`, diagnostic event `blocked` + `per_tx_cap`.
- Expired (expiry set to 1): `HostError: Error(Contract, #10)` (= Expired), diagnostic event contains `blocked` + `expired`.
- Note: the first proof run printed empty diagnostic events because the script read `results[].events` (empty on revert); the events live on the top-level simulation response (`resp.events`). Fixed in `scripts/phase2-testnet-proof.py`; the `blocked:*` events above were then verified directly against vault #4. Revoked path is covered by unit test only — vault #4 was deliberately NOT revoked (it stays usable for Phase 3).

### Balances verified on Horizon after the proof run

- Owner USDC: 3.0000000 (4.0 − 1.0 funding for vault #4), XLM 19,991.42
- Vault #4 USDC: 0.9900000, spent_today 100,000, caps 500,000/1,000,000, expiry 1828985300, revoked=false, no pending caps
- Merchant USDC: 0.0200000 (0.01 from vault #1 + 0.01 from vault #4)
- Vault #1 untouched by Phase 2 (still holds 0.99 USDC); no DEX swap needed — owner balance covered the funding.

### How to replay

```sh
/tmp/stellar-venv/bin/python scripts/phase2-testnet-proof.py  # deploys a fresh vault, runs the whole proof
/tmp/stellar-venv/bin/python scripts/testnet-invoke.py CCDM7LRL2HOSNPBXEHIMJRBRJUSLZPGDALDEJPGE7RSWMFLITAFFIHJY get_config
/tmp/stellar-venv/bin/python scripts/testnet-invoke.py CCDM7LRL2HOSNPBXEHIMJRBRJUSLZPGDALDEJPGE7RSWMFLITAFFIHJY set_caps 800000 1000000
/tmp/stellar-venv/bin/python scripts/testnet-invoke.py CCDM7LRL2HOSNPBXEHIMJRBRJUSLZPGDALDEJPGE7RSWMFLITAFFIHJY get_pending_caps
```
