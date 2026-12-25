# Guard Orbit

A Soroban agent wallet for **Stellar Hacks: Full Orbit** (DoraHacks, 14–29 Dec 2026).
A payment settles **only if the price check also passes — and fails closed when it does not.**

## What It Is

An agent wallet that holds testnet USDC in a Soroban vault and pays a demo
merchant 0.01 USDC per purchase — but only after two independent on-chain
checks pass:

## The Product — How an Agent Actually Uses It

The vault is a smart contract, so there is no API key — an agent connects
by running the MCP server in [`agent_connector/`](agent_connector/),
which signs with the owner's **local** Stellar key and calls the vault's
guarded `pay`. Four tools: `get_balance`, `get_guard_status`,
`get_limits`, `pay`. Full detail: [`docs/AGENT_CONNECTOR.md`](docs/AGENT_CONNECTOR.md).

```sh
~/workspace/.stellar-venv/bin/python agent_connector/demo_agent.py
# guard check -> limits check -> pay 0.01 USDC -> Horizon verification
```

Live proof (21 Dec 2026, via MCP tools only): pay 0.01 USDC vault →
merchant, tx `afdbb92cf2997f388e87ef74dd8e73c523d8fe7a2548f6bb85a4f747c1d2d54c`,
ledger 6355064, verified on Horizon.

The website also has a real Pay flow (Varial Wallet, testnet, **owner only**):
the contract requires the owner's signature, so a visitor's Varial Wallet
address cannot pay from the selected vault — the page says so plainly. The owner
connects Varial Wallet, the page builds a real Soroban `pay`, simulates it,
asks Varial Wallet to sign, and submits it. The Varial Wallet handshake itself
was not testable in this VM (no extension exists there); the
transaction-construction + simulation path was proven in Node.

## Website

A simple wallet-style page lives in [`website/`](website/) — one centered
wallet card with the live vault balance, limits, allowlist, activity,
and the price guard. It has a **vault selector: Vault #2 (the developer's own
Varial Wallet vault, default), Vault #7 (demo vault), Vault #8 (price-band
demo vault, 0.5.0) and Vault #9 (agent-keys demo vault, 0.6.0)**. Plain HTML/CSS/JS,
no backend; the signing code is bundled locally (`soroban.bundle.js`,
built from `soroban.js` with esbuild — no CDN at runtime). Vault #9's
card shows its agent key read-only (address, caps, expiry, revoked or
not); the website's Pay stays owner-only via Varial Wallet — Varial Wallet
holds the owner key, not the agent key — so there is no agent-pay
button on the page.

**Try the guard — no signing needed:** a card below Pay lets any
visitor run a real simulation against the selected vault — Pay $1 /
$5 / $25, plus Agent pay $1 on Vault #9 — with the live guard verdict
in plain words (e.g. Pay $25 → blocked #6, per-transaction cap).
Nothing is signed or submitted; every run re-reads live vault state
and both feed prices first. The band has no scenario button on
purpose (Soroban only simulates one operation at a time); the card
links the real on-chain Vault #8 band-block proof instead. See
[`website/README.md`](website/README.md) and
[`scripts/test-try-guard.mjs`](scripts/test-try-guard.mjs).

**Live: https://guardorbit.vercel.app** (deployed 21 Dec 2026, Vercel project `lumenpay`).

- **Deploy:** import the repo in Vercel, set **Root Directory** to `website`,
  Framework Preset **Other**, no build command — see
  [`website/README.md`](website/README.md).

1. **Policy** — per-transaction cap (5 USDC), daily cap (20 USDC),
   recipient allowlist, expiry. The owner can revoke instantly; raising a
   limit takes effect only after a 24-hour delay (lowering is immediate).
2. **Per-agent session keys (Phase 4)** — the owner grants one agent a
   scoped key (`grant_agent`: per-tx cap, daily cap, expiry) and the
   agent pays with its OWN key via `agent_pay`, under the agent's caps
   *and* the vault's caps, allowlist and guard. The agent key can never
   touch the owner's XLM or anything outside this vault, and the owner
   revokes one agent instantly (`revoke_agent`) without touching the
   owner key. Before this, an agent had to hold the owner's full key.
   See [`docs/AGENT_KEYS.md`](docs/AGENT_KEYS.md).
3. **Fail-closed price guard** — before any payment, the vault reads the
   USDC/USD price from **two** live oracles, Reflector (SEP-40) and RedStone,
   and blocks the payment if either feed is stale, missing, non-positive, or
   the two disagree by more than 200 bps (2%). Staleness is judged per
   feed, not with one bound for both: Reflector must be under 3,600 s old,
   RedStone under 43,200 s (12 h) (their testnet push cadences differ by an order
   of magnitude). Vault #8 (`guarded-wallet 0.5.0`) adds an **absolute price
   band, $0.95–$1.05**: either price outside the band blocks with reason
   `out_of_band`, even when both feeds agree — the check that catches two
   feeds wrong together (see `docs/PRICE_GUARD.md`, Phase 3c).
   A missing price entry **blocks the payment — it never
   skips the check.**

Every attempt — allowed, over-cap, wrong recipient, stale price — is recorded
in an append-only audit log (`data/audit.json`) with its transaction hash, so
anyone can replay it.

## How to Judge This in 2 Minutes

| Criterion (points) | What to look at | Proof |
|---|---|---|
| Working product (30) | Run the one-command demo below, or open the dashboard | Real testnet pays + blocks, tx hashes in the table below |
| Innovation (25) | The fail-closed price guard — no price, no payment | Failure-mode story below; guard design in [`docs/PRICE_GUARD.md`](docs/PRICE_GUARD.md) |
| Market fit (25) | An agent wallet that cannot spend on a stale price — the failure that loses real money in production agent wallets | Policy + guard + audit log, all enforced on-chain |
| Code quality (20) | `cargo test` + merchant + dashboard tests, all green from a fresh clone | 127/127 tests (see below); clone-fresh verification in [`docs/PROGRESS.md`](docs/PROGRESS.md) |

## Why It Matters

This guard targets a real failure mode. When a price entry is missing, a
vault can **skip** its checks and settle at a cached price — the check
silently does nothing, and money moves on stale data. The same class of bug
— "no price, so skip the check" — is exactly what this wallet refuses to do:
no price, no payment. The guard is check 0 of `pay`,
before revoked / expiry / policy, and it reverts with
`Error(Contract, #12)` (`PriceGuardBlocked`) plus a `blocked:price` event
naming the reason (`missing`, `stale`, `deviation`, …).

Generic policy wallets already exist for this hackathon. They enforce budgets
and allowlists, but they do not do a fail-closed on-chain oracle check. That
check is this project's contribution.

## One-Command Demo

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

Reuses vault #7 on Stellar testnet and runs the whole story end to end:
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

# Tests — 127/127 total (cargo 50/50, merchant 21/21, dashboard 33/33, agent-connector 23/23)
cargo test
python3 -m unittest discover -s merchant -v
/tmp/stellar-venv/bin/python -m unittest scripts.test_dashboard -v
/tmp/stellar-venv/bin/python -m unittest discover -s agent_connector -v
```

## If the Guard Blocks

A block means the vault refused to pay on a missing, stale, or disputed
price — fail-closed, by design. Do not work around it silently.

1. **Read the reason** on the dashboard (or `scripts/guard-health.py`):
   `stale` / `missing` / `deviation` / `nonpositive`, and which feed.
   Each feed is judged against its own bound — Reflector 3,600 s (1 h),
   RedStone 43,200 s (12 h) — and the dashboard shows each feed's freshness
   margin, e.g. RedStone at 5,466 s of a 43,200 s bound is fresh with
   37,734 s left.
2. **Wait for a fresh tick first.** Reflector ticks every ~5 min; RedStone
   testnet USDC ticks are slow — measured gaps up to 30,200 s (~8.4 h) —
   so a stale RedStone feed can take most of a day to refresh. The 43,200 s
   RedStone bound is final (measured 17 Dec 2026, ~43% margin over the
   longest observed gap; see `docs/PROGRESS.md`). Re-run the health check.
3. **Only if you must demo now:** the owner can loosen the RedStone bound
   deliberately with `set_guard_params 3600 86400 200` (24 h), run the demo,
   then restore `set_guard_params 3600 43200 200` — and say so. Trade-off:
   a wider window accepts older prices, so a dead feed is caught later.
   Never loosen it silently.

## Screenshots & Video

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

## Live on Testnet (All Verified on Horizon)

| Item | Address / hash |
|---|---|
| Vault #2 (the developer's vault), `guarded-wallet 0.4.0` | `CBPNHMCBKJ7B4MZER7ZPASNWVCFJZNFFH3MNEME2VXN4XQKIY6YCNC2Z` — deployed 21 Dec 2026, funded 100 USDC, **initialized by the developer on 21 Dec 2026** (Varial Wallet signatures, via “Set up this vault” on the website): init `40cb8386f0ea78f74a7a3a758980ef9e54ca41f3208cc8fa80ffc7bdb69c404c`, ledger 6362875; set_guard `12b9a1f76be4ce0621a77dcb7ad6d0d9570bfee7da0bce269664981c4538066a`, ledger 6362877; add_recipient `f81eb858dbdd7143ddb327651679bd6c16a91843b27c146b65828801d7a6fb69`, ledger 6362879 |
| Vault #8 (price-band demo), `guarded-wallet 0.5.0` | `CBXTFSOQHWCMAYGKKVILLIRMYOLJIH2Z5T66MYAVONG3XGRBEDDHNVIB` — deployed 21 Dec 2026, funded 100 USDC, guard (3600, 43200, 200) + absolute band $0.95–$1.05; good pay, forced out-of-band block, recovery pay all proven (see below) |
| Vault #9 (agent-keys demo), `guarded-wallet 0.6.0` | `CDGU6FRRCWBASPUKLOHJZAB4COFJWIPOQTYCAT7QZYHFQSLAKVMJHT3K` — deployed 21 Dec 2026, funded 100 USDC, guard (3600, 43200, 200) + band $0.95–$1.05; demo agent `GDEK7EG6PW5HJM2CKOE7TDP4B25274CFIUW44HEKF5KQ3BI3ZX6JYZXH` granted 1 USDC/tx, 5 USDC/day, 7-day expiry; good agent pay (signed by the agent key), forced #15 block, revoke, post-revoke #13 block, owner pay, re-grant, MCP agent pay all proven (see below) |
| Demo agent (Vault #9 session key) | `GDEK7EG6PW5HJM2CKOE7TDP4B25274CFIUW44HEKF5KQ3BI3ZX6JYZXH` — testnet XLM for fees only (Friendbot), never holds USDC; secret only in `~/.config/stellar/identity/agent-demo.toml`, never in the repo |
| Vault #7 (demo), `guarded-wallet 0.4.0` | `CDGSYZ72HPEUFCJH2W7FWUN4K3S4YZXTUG6YZ2NF4YQVRH5FHOQYVVOP` |
| Vault #5 (history), `guarded-wallet 0.3.0` | `CDZU4ZWT73AOFLCCBAFOQEIJKHUQWLQ6L5XM6FBISNY5XGCBTQVCNIPO` |
| Testnet USDC | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| Owner (Vault #7) | `GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3` |
| Owner (Vault #2, the developer's Varial Wallet) | `GCN4SXRJCY5BXW43TVT3I7RR5X4JJ34VO6UBTW5NJAXLK4FTOY2I6SLZ` |
| Merchant | `GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX` |
| Reflector External feed (SEP-40) | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` |
| RedStone multi-feed adapter | `CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3` |

Key transactions (Stellar testnet):

- **Vault #2 created: `2108efbe255186dcfd3e63ae5d5098ada91c394bd6de8135223cf1b271c01c2a`, ledger 6362578** (same wasm as Vault #7, sha256 `909dd437…61ea`); fund 100 USDC: `77dcbd697e77148a03c4e91ad678589ce77a4d07e2b66a9b619a791206195e2c`, ledger 6362583 (swap 100 USDC for 45.68 XLM, tx `2be91c7e3c7a5ed048b6e0aee78f9de6c143115d3d8aa69900629319d059f491`, ledger 6362581). Vault #2 was **initialized by the developer on 21 Dec 2026** (init `40cb8386f0ea78f74a7a3a758980ef9e54ca41f3208cc8fa80ffc7bdb69c404c`, ledger 6362875; set_guard `12b9a1f76be4ce0621a77dcb7ad6d0d9570bfee7da0bce269664981c4538066a`, ledger 6362877; add_recipient `f81eb858dbdd7143ddb327651679bd6c16a91843b27c146b65828801d7a6fb69`, ledger 6362879); first owner-signed website pays: 0.01 USDC (`24bdb5e4b66ab8576b6b1da4372ca996d7b129508ad54e10487f946f7e5624de`, ledger 6362892), $5 (`486c15f088c339281a334bab413c06a4b9caa2497ccb7f67d4d81c59c687cb3f`, ledger 6363037), $3 (`fecdc3ecdefbfde8020d3714e1a683f4cd03323d58bfddaa281b20f2db0e9b96`, ledger 6363114), $1 (`812bb56c968a7481ef2a1ca65be4de07d2c7cc6b07b03d52da8a76fcc18f1a55`, ledger 6363209); cap test: two $5 pays (`ddb2b019fddfde704d0399d06f5715675263937b2d664bb5320145772dbfbc1b`, ledger 6363384; `5f20051cc38859f69c4cb2659cd119b9e447cb29c3393d8929c2768947e2c9d9`, ledger 6363388) then a third $5 blocked by the daily cap (`Error(Contract, #7)`, no tx hash).
- **Vault #9 (agent-keys demo, `guarded-wallet 0.6.0`, wasm sha256 `2ea923f5…277e`): good agent pay $1 `c41a52df22bae842d50d8f54f1d388a8380bc58c5d0a3d204884c3bab7bd1cc2`, ledger 6364017** — Horizon `source_account` is the agent address `GDEK…YZXH` (the owner key did not sign); Reflector $0.99978986 (133 s old), RedStone $0.99979946 (18,223 s old), deviation 0 bps; **grant** `7b5c754c65453dd051d9844ecf57952a7eb5614f67843ff4a12a26c30b394d65`, ledger 6364015 (agent 1 USDC/tx, 5 USDC/day, 7-day expiry); **forced #15 block**: agent tries $5, simulation reverts `HostError: Error(Contract, #15)` + `blocked`/`agent_per_tx_cap` (no tx hash); **revoke** `ec989c23249a610a26d5a707d942fd83217667b504770ac1ef40892632b19db5`, ledger 6364018; **post-revoke #13 block**: agent tries $1, simulation reverts `HostError: Error(Contract, #13)` + `blocked`/`agent_not_authorized` (no tx hash); **owner pay $1 `bd2cb31e7a2b077828f4074fec41b9d3327f5fa7e529d8119ecc43b784c23d1a`, ledger 6364019** (owner path untouched); **re-grant** `c6731541df28e11f31d12289bea7b67448433017a7aa55bec65b08e0e223810b`, ledger 6364028; **MCP agent pay $1 `e519c863f77fa914027c750079d1ef6dd22f526673d696f24c9188dbf3e02ff9`, ledger 6364053** (through the MCP server only, `AGENT_IDENTITY=agent-demo`, Horizon source = agent address). Vault #9 init: `e59ded9b374a7e854ee3fb34cb2727898b4126b1465bcbf1c7fd1a336b7e3644`, ledger 6364011; fund 100 USDC: `593fe33df2c2cb189f59f7b47839ee777ec51c77c0c6485df9cf4f95f0e788d0`, ledger 6364014 (swap 100 USDC for 45.7043529 XLM, tx `99c4f4281f53cdb16ab3b4c70788e7fa12bd4c8fde5a6cf023fb9e0b33966109`, ledger 6364007). Vault #9 state after the proof: balance 97.00 USDC, `spent_today` 3.00 / 20 USDC (agent 2.00 / 5, owner 1.00), merchant USDC 42.14.
- **Vault #8 (price-band demo, `guarded-wallet 0.5.0`, wasm sha256 `0b6c6720…240f3`): good pay 5.00 USDC `976b9bc24f0ba60c6333ef99285fdaa61b07f68c6ee01dd56c85501ba7cb03f5`, ledger 6363518** — Reflector $0.99979315 (38 s old), RedStone $0.99979946 (15,728 s old), both inside the $0.95–$1.05 band; **forced out-of-band block**: band tightened to $0.90–$0.95 (`e5b806da9e83b2e3efc9ac55aed178f026ea1dd0b26cf6acc14e52bd96522d0c`, ledger 6363519), pay simulation reverts `HostError: Error(Contract, #12)` + `blocked:price`/`out_of_band` (no tx hash); band restored to $0.95–$1.05 (`f79bad8661c301a073591a9f9b81d12101a9eced44f99d845323c0087831619c`, ledger 6363520); **recovery pay 5.00 USDC `5848fd29cf62961f33d98c788884bd833ead69ae4e42427255a72b6340b21d55`, ledger 6363521**. Vault #8 init: `776158750c4c3bdf010f17e83d33f536737e804f02ba62f3565c37035785149d`, ledger 6363513; fund 100 USDC: `ad18cd33bba24d38534fe6233bc3ed0d729f166dc34ea67902c79b5952111eb6`, ledger 6363516 (swap 100 USDC for 45.6953385 XLM, tx `ebb153f647894a581242739854db0a47d41411c4236fac8ea7334f0a8356acf9`, ledger 6363509). Vault #8 state after the proof: balance 90.00 USDC, `spent_today` 10.00 / 20 USDC, merchant USDC 39.14.
- **Good pay, 5.00 USDC (Vault #7): `97a5b45430e7abbbc488c415280850eb0b53989780b230ecc38dbb93e13ee45b`, ledger 6353513** — RedStone tick 4,576 s old at pay time (past the old 7,200 s single bound, inside the new 43,200 s bound), Reflector 116 s old
- **Recovery pay, 5.00 USDC (Vault #7): `b91097b3755421203eefd0f0527343c5c9e8093f0b8270f9f9b00b5721415e72`, ledger 6353516**
- Vault #7 init: `005f4fd6002dcdbd8d86a3a46548910ee06284f07ff93c0f315623c2e94c62f2`, ledger 6353509; fund 100 USDC: `117a33696dce21b6e9f5d5f018a659c2a027c0699fc18c380e0458e6bf1e3a52`, ledger 6353512
- Good pay, 0.01 USDC (Vault #7 demo replay): `4f9d69f778e88b0eb335ae829f9fd77cc69fb796805f8c87b1fc6be35fffefd6`, ledger 6353541
- Recovery pay, 0.01 USDC (Vault #7 demo replay): `32fae2385d2052466f8adc622d73056544a943f53670679ba5b86ef132bb0a08`, ledger 6353546
- Merchant live buy, 0.01 USDC (Vault #7): `dca4224dcee2f23e223507eac529080d971db6f612db2f0d162101d74717a4a9`, ledger 6353553
- Merchant live buy, 0.01 USDC (Vault #5): `ced7ddd3f6c13606f0ebf9dd896c6236e87e5f6b160b85f3400e2fbfaed33d1c`, ledger 6285340
- Good pay (Phase 3): `f38c3945f9666dd67d564209cd0491bc34b7a5dfca9166272ffe8dac697070c2`, ledger 6285280
- Recovery pay (Phase 3): `c35d337803905b045c091ac7a50a32ca7c5abd8f249ee3cb9ff40d212fe67362`, ledger 6285283
- Good pay (Phase 4 replay): `00774f178f02e5f7b17fb6373c01115bffdafafd5617302ef17243501c973a6b`, ledger 6285351
- Recovery pay (Phase 4 replay): `0bf371e77a49b2e62c78f63d18b8bbf645c339618198256a5eb48283b16b4592`, ledger 6285357
- Blocked pays have **no** tx hash — a Soroban revert is never submitted;
  the proof is the simulation error `HostError: Error(Contract, #12)` plus
  the diagnostic `blocked:price` event.

Vault #7 state after the 21 Dec 2026 proof + demo replay + merchant buy
(live-verified): balance 89.97 USDC, `spent_today` 10.03 / 20 USDC,
merchant USDC 10.12, owner USDC 2.00, audit log 16 entries. Vault #5
state after the 17 Dec 2026 clone-fresh replay: balance 0.93 USDC,
`spent_today` 0.07 / 0.10 USDC, merchant USDC 0.09, audit log 10 entries.
Full receipts: [`docs/PROGRESS.md`](docs/PROGRESS.md).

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
- **Phase 7 (17–21 Dec): done.** Per-feed staleness bounds + upscale.
  The single 7,200 s bound false-blocked a healthy RedStone tick live
  (7,406 s old while Reflector was 106 s old), so the guard now judges
  each feed against its own bound — Reflector 3,600 s, RedStone 43,200 s
  (final, measured: two transitions, gaps 30,200 s and 12,470 s) — and
  **Vault #7 is deployed and proven on testnet 21 Dec 2026**
  (`guarded-wallet 0.4.0`, caps per-tx 5 / daily 20 USDC): good pay
  5.00 USDC with a 4,576 s-old RedStone tick, forced deviation block
  (#12), recovery pay 5.00 USDC, demo replay, and a merchant buy all
  settled. See [`docs/PROGRESS.md`](docs/PROGRESS.md) and the vault
  table above. Vault #5 is kept as history; Vault #6 is superseded.
- **Phase 3c (21 Dec): done.** Absolute price band in `guarded-wallet
  0.5.0` — either feed price outside $0.95–$1.05 blocks with reason
  `out_of_band` (error #12), owner-tunable via `set_price_band`. **Vault
  #8 is deployed and proven on testnet 21 Dec 2026** (caps per-tx 5 /
  daily 20 USDC): good pay 5.00 USDC with both feeds inside the band,
  forced out-of-band block by tightening the band to $0.90–$0.95, band
  restored, recovery pay 5.00 USDC. The website now lists Vault #8
  alongside Vault #2 and Vault #7. Chainlink USDC/USD was verified live
  on testnet as a possible third feed (proxy
  `CBUF6IADAWPWIDWRTHJNINKXHG2UTIQ6TU2F2HRAXWAI7OT3KJPKK6O4`,
  $0.99983542, ~12.2 h old, 24 h heartbeat) — median-of-3 is a real
  follow-up, not implemented; note it would NOT fix two feeds wrong
  together (median of [0.85, 0.85, 1.00] is 0.85). See
  [`docs/PRICE_GUARD.md`](docs/PRICE_GUARD.md) (Phase 3c addendum).
  **Tests: 101/101** (cargo 33/33, merchant 21/21, dashboard 33/33,
  agent-connector 14/14).
- **Phase 4 — agent keys (21 Dec): done.** Per-agent session keys in
  `guarded-wallet 0.6.0` — contract-level agent registry (`grant_agent`
  / `revoke_agent` / `agent_pay` / `get_agent`), the agent signs with
  its OWN key under its own caps + expiry, on top of the vault's caps,
  allowlist and guard. **Vault #9 is deployed and proven on testnet
  21 Dec 2026** (caps per-tx 5 / daily 20 USDC, guard + band): grant,
  good agent pay $1 (Horizon source = the agent address — the owner
  key never signed it), forced #15 block on a $5 attempt, revoke,
  post-revoke #13 block, owner pay $1 (owner path untouched), re-grant,
  and a $1 agent pay through the MCP server in agent mode
  (`AGENT_IDENTITY=agent-demo`). The website lists Vault #9 with the
  agent key shown read-only; its Pay stays owner-only via Varial Wallet.
  See [`docs/AGENT_KEYS.md`](docs/AGENT_KEYS.md) and
  [`docs/PROGRESS.md`](docs/PROGRESS.md).
  **Tests: 125/125** (cargo 48/48, merchant 21/21, dashboard 33/33,
  agent-connector 23/23).
- **Checked-deviation fix #1 (25 Dec): done.** The deviation check now uses checked
  arithmetic (`checked_mul` / `checked_add`) so an absurd oracle price
  blocks the payment fail-closed instead of panicking the contract
  (`guarded-wallet 0.6.1`). Two new unit tests prove the overflow cases
  block with `PriceGuardBlocked` (both fail on the old code, pass on the
  new). **Vault #10 is deployed and proven on testnet 25 Dec 2026**
  (`CDIXV7DX57QOLS2CCILMDPMJRGJSXK3SKTP3ITS6DNTJ5WYFSZVNPZQF`, caps
  per-tx 5 / daily 20 USDC, guard + band): good pay $5, forced #12 block
  (deviation tightened to 0), recovery pay $5. The website now deploys
  the 0.6.1 wasm for new vaults (SHA-256 checked before building).
  **Tests: 127/127** (cargo 50/50, merchant 21/21, dashboard 33/33,
  agent-connector 23/23).
- **Next:** smart-account identity layer (see below) and DoraHacks
  submission (draft: [`docs/SUBMISSION_DRAFT.md`](docs/SUBMISSION_DRAFT.md)).

## What Is Real, What Is Not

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
measured gaps up to 30,200 s (~8.4 h) — so each feed is judged against
its own bound: Reflector 3,600 s, RedStone 43,200 s (12 h, final, Phase 7;
Vault #5 used a single 7,200 s bound for both). The 43,200 s bound is
~43% above the longest observed gap (cadence log
`data/redstone-cadence-2026-12-17.log`). If a demo runs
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
