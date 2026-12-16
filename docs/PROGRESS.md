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
