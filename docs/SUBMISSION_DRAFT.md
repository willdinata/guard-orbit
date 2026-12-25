# DoraHacks submission — DRAFT (not submitted)

> **Status: draft only.** Do NOT submit, register, push to GitHub, or do KYC
> from this file.
> Last updated: **26 Dec 2026**, HEAD `e86628c` — brand clean-up: no Exponent,
> no model brand, wallet renamed Freighter → Varial Wallet, SDK swapped to
> `@stellar/varial-sdk` 7.0.0 (live connect proven by Will).
> Submit planned **26 Dec 2026** (Will, changed from 27 Dec).
> Deadline: **29 Dec 2026, 20:00 UTC**. Hackathon: Stellar Hacks: Full Orbit,
> DoraHacks, submissions 14–29 Dec 2026, $10,000 in XLM for the top 10.
> Judging: Working product 30 / Innovation 25 / Market fit 25 / Code quality 20.
> Only work done 14–29 Dec 2026 counts.

## Project title

**Guard Orbit — a fail-closed agent wallet for Stellar**

## One-line pitch

An agent wallet that pays only when the price check passes — and refuses to
pay when the price is missing, stale, or disputed.

## Description

AI agents that spend money need a wallet that cannot be tricked into paying
on bad data. Guard Orbit is a Soroban vault on Stellar testnet that
holds testnet USDC and enforces two layers before any payment settles:

- **Policy:** per-transaction cap (5 USDC), daily cap (20 USDC),
  recipient allowlist, expiry. The 5 USDC is the maximum per payment, not
  the only amount — the website's Pay section offers $1 / $3 / $5 as quick
  amounts (the vault itself accepts any amount up to the cap — the 0.01 USDC
  proof pays show that). The owner can revoke instantly; raising a
  limit takes effect only after a 24-hour delay. (Vault #5, kept as
  history, used 0.05 / 0.10 USDC caps.)
- **Fail-closed price guard (the core contribution):** before any payment,
  the vault reads USDC/USD from two live oracles — Reflector (SEP-40) and
  RedStone — and blocks the payment if either feed is stale, missing,
  non-positive, or the two disagree by more than 200 bps. A missing price
  entry blocks the payment; it never skips the check. Each feed has its own
  staleness bound, set from its measured testnet cadence: Reflector 3,600 s
  (ticks every ~5 min), RedStone 43,200 s (12 h, final — two transitions
  measured 17 Dec 2026, gaps 30,200 s and 12,470 s). **Vault #8
  (`guarded-wallet 0.5.0`) adds an absolute price band, $0.95–$1.05:**
  either price outside the band blocks with reason `out_of_band`, even
  when both feeds agree — the check that catches two feeds wrong
  together.

This targets a real failure mode: when a price entry is missing, a vault
can silently skip its checks and settle at a cached price. This wallet
refuses to do that — no price, no payment.

What is proven live on Stellar testnet (all verified on Horizon):

- Good pays at scale (5.00 USDC each), a forced price-guard block
  (`Error(Contract, #12)` + `blocked:price` event), and recovery pays —
  via the Phase 7 proof on Vault #7 and the one-command demo replay
  (`scripts/demo-replay.py`), plus a demo merchant whose `POST /buy`
  settles through the vault's guarded `pay` (live buy tx `dca4224d…`,
  ledger 6353553). The 5.00 USDC good pay settled with a RedStone tick
  4,576 s old — past the old 7,200 s single bound, inside the new
  43,200 s bound.
- A live dashboard showing vault balance, caps, live oracle prices with
  ages, deviation, guard verdict, and an append-only audit log (39 entries, including 4 clearly-marked simulations with outcome `simulated` and no tx hash).
- 127/127 tests pass (cargo 50/50, merchant 21/21, dashboard 33/33, agent-connector 23/23).
- Website harnesses at HEAD: create-vault smoke 91/91, app allowlist 30/30, auth 12/12 (incl. reload on every login/register/logout, demo reset on every demo login/logout), allowlist pre-check 8/8, try-guard 21/21.
- **Price-band proof (Vault #8, 21 Dec 2026):** good pay $5
  (`976b9bc2…`, ledger 6363518) with both feeds inside the $0.95–$1.05
  band; forced block by tightening the band to $0.90–$0.95
  (`Error(Contract, #12)` + `blocked:price`/`out_of_band`, no tx hash);
  band restored; recovery pay $5 (`5848fd29…`, ledger 6363521).
- **Per-agent session keys (Vault #9, 21 Dec 2026):** the owner grants
  one agent a scoped key (1 USDC/tx, 5 USDC/day, 7-day expiry) and the
  agent pays with its OWN key via `agent_pay` — good agent pay $1
  (`c41a52df…`, ledger 6364017, Horizon source = the agent address);
  forced block on a $5 attempt (`Error(Contract, #15)`
  `AgentOverPerTxCap`, no tx hash); revoke; post-revoke block
  (`Error(Contract, #13)` `AgentNotAuthorized`, no tx hash); owner pay
  $1 (`bd2cb31e…`, ledger 6364019); re-grant; and a $1 agent pay
  through the MCP server in agent mode (`e519c863…`, ledger 6364053).

**Product surface (added 21 Dec 2026, after Will put the submission on
hold to build the product first):** an MCP server (`agent_connector/`)
exposes the vault as four real tools — `get_balance`, `get_guard_status`,
`get_limits`, `pay` — so an agent connects with no API key (it runs the
server, which signs with the owner's local key). Proven live via MCP:
pay 0.01 USDC vault → merchant, tx
`afdbb92cf2997f388e87ef74dd8e73c523d8fe7a2548f6bb85a4f747c1d2d54c`,
ledger 6355064. The website
(https://guardorbit.vercel.app) also has a real Pay
flow — Varial Wallet, testnet, owner only (the contract requires the owner's
signature). Proven end-to-end by Will himself on 21 Dec 2026: he set up
Vault #2 in Varial Wallet (init, set_guard, add_recipient, ledgers
6362875/6362877/6362879) and paid 0.01 USDC to the merchant from the
website, tx `24bdb5e4b66ab8576b6b1da4372ca996d7b129508ad54e10487f946f7e5624de`,
ledger 6362892. Full detail: `docs/AGENT_CONNECTOR.md`.

**Create your own vault (added 21 Dec 2026, merged to live the same day):** any visitor can deploy
their own vault from the website — connect Varial Wallet on testnet, the
page checks their testnet XLM live (friendbot link prefilled under
~1 XLM), then 4 signatures, each simulated first: upload the tracked
0.6.1 wasm (SHA-256 checked before building), create the contract
(address read from the simulation's return value), init (owner =
visitor, caps 5 / 20 USDC, 1-year expiry), set_guard (Reflector +
RedStone, defaults 3600 / 43200 s, 200 bps, band $0.95–$1.05).
The allowlist starts empty — the owner adds their own recipients in
the Allowlist section, each with a note (keterangan); the section
shows the selected vault's real allowlist, read live with
`get_allowlist`, and Pay pays the recipient chosen in its "Pay to"
picker. The vault is remembered in the browser as
“My vault” and joins the vault picker; funding it with testnet USDC
is manual (friendbot + Circle faucet checklist on the page). Proven live on 21 Dec 2026 by Will himself, from his phone: he created a
second vault from the page (`CDBUR463CDMK36JM3G5SQZZSL7AWLI4ZT4LUIIQK4KI26OOS4WXII6VX`,
created 21:03 WIB, owner his new Varial Wallet address) — upload, create, init,
set_guard, each simulated first — then funded it with the on-page Deposit
button (20 USDC SAC transfer, tx `85122a96…`, 21:41:02 WIB) and paid five
times to his own wallet as merchant ($1, $3, $5, $5, $5; txs `c0267e2a…`,
`e41c6540…`, `01fa631b…`, `b3e02ef4…`, `61760474…`, 21:41–21:42 WIB). The
vault ended at 1.00 USDC, spent 19.00/20 for the day. A first vault
(`CB36…53V4`, created 20:22 WIB) proved the same flow earlier that day.
The allowlist starts empty; the owner adds/removes recipients with a note,
the page reads the live allowlist with `get_allowlist`, and Pay pays the
recipient chosen in its "Pay to" picker. Website harnesses at HEAD:
create-vault smoke 91/91, app allowlist 30/30, auth 12/12, allowlist
pre-check 8/8, try-guard 21/21.

Honest limits, stated in the README: the merchant's HTTP layer is a plain
`POST /buy` trigger, not a spec x402/MPP flow — those protocols settle by
direct SAC transfer, which would bypass the vault's guard and caps, so they
were deliberately not routed through. The vault is hand-rolled; OpenZeppelin
`stellar-accounts` was evaluated and not adopted for these phases (SDK
mismatch, no allowlist/cap-delay policies). Testnet only, no real funds.
Accounts are stored in the browser only (no backend yet): a registered
account works in the browser where it was created; the judges' demo account
works in any browser.

## Repository

**GitHub URL: https://github.com/willdinata/guard-orbit** (public, HEAD `e86628c`, pushed 26 Dec 2026).

## Contract IDs and transaction hashes (Stellar testnet)

| Item | Value |
|---|---|
| Vault #2 (Will's vault), `guarded-wallet 0.4.0` | `CBPNHMCBKJ7B4MZER7ZPASNWVCFJZNFFH3MNEME2VXN4XQKIY6YCNC2Z` — deployed 21 Dec 2026, funded 100 USDC, **initialized by Will himself on 21 Dec 2026** (his Varial Wallet signatures, via “Set up this vault” on the website): init `40cb8386f0ea78f74a7a3a758980ef9e54ca41f3208cc8fa80ffc7bdb69c404c`, ledger 6362875; set_guard `12b9a1f76be4ce0621a77dcb7ad6d0d9570bfee7da0bce269664981c4538066a`, ledger 6362877; add_recipient `f81eb858dbdd7143ddb327651679bd6c16a91843b27c146b65828801d7a6fb69`, ledger 6362879. First owner-signed website pay (0.01 USDC, vault → merchant): `24bdb5e4b66ab8576b6b1da4372ca996d7b129508ad54e10487f946f7e5624de`, ledger 6362892 |
| Vault #7 (demo), `guarded-wallet 0.4.0` | `CDGSYZ72HPEUFCJH2W7FWUN4K3S4YZXTUG6YZ2NF4YQVRH5FHOQYVVOP` |
| Vault #8 (price-band demo), `guarded-wallet 0.5.0` | `CBXTFSOQHWCMAYGKKVILLIRMYOLJIH2Z5T66MYAVONG3XGRBEDDHNVIB` — deployed 21 Dec 2026, funded 100 USDC, guard (3600, 43200, 200) + absolute band $0.95–$1.05; good pay, forced out-of-band block, recovery pay all proven (see below) |
| Vault #9 (agent-keys demo), `guarded-wallet 0.6.0` | `CDGU6FRRCWBASPUKLOHJZAB4COFJWIPOQTYCAT7QZYHFQSLAKVMJHT3K` — deployed 21 Dec 2026, funded 100 USDC, guard (3600, 43200, 200) + band $0.95–$1.05; demo agent `GDEK7EG6PW5HJM2CKOE7TDP4B25274CFIUW44HEKF5KQ3BI3ZX6JYZXH` (1 USDC/tx, 5 USDC/day, 7-day expiry); good agent pay, forced #15 block, revoke, post-revoke #13 block, owner pay, re-grant, MCP agent pay all proven (see below) |
| Vault #10 (checked-deviation fix proof), `guarded-wallet 0.6.1` | `CDIXV7DX57QOLS2CCILMDPMJRGJSXK3SKTP3ITS6DNTJ5WYFSZVNPZQF` — deployed 25 Dec 2026, funded 100 USDC, guard (3600, 43200, 200) + band $0.95–$1.05; good pay $5, forced #12 block (deviation tightened to 0), recovery pay $5, all proven (see below) |
| Vault #5 (history), `guarded-wallet 0.3.0` | `CDZU4ZWT73AOFLCCBAFOQEIJKHUQWLQ6L5XM6FBISNY5XGCBTQVCNIPO` |
| Vault #6 | `CBY6GPCPGJBHETOY3FH66CBJS7ALYJQY4H5HUWRPFUNKSK7J4VS6DJII` — SUPERSEDED, old single-bound guard, do not use as demo vault |
| Testnet USDC | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` |
| Owner (Vault #7) | `GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3` |
| Owner (Vault #8, same guarded-owner) | `GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3` |
| Owner (Vault #2, Will's Varial Wallet) | `GCN4SXRJCY5BXW43TVT3I7RR5X4JJ34VO6UBTW5NJAXLK4FTOY2I6SLZ` |
| Merchant | `GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX` |
| Reflector External feed (SEP-40) | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` |
| RedStone multi-feed adapter | `CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3` |
| Vault #7 init | `005f4fd6002dcdbd8d86a3a46548910ee06284f07ff93c0f315623c2e94c62f2`, ledger 6353509 |
| Vault #2 created | `2108efbe255186dcfd3e63ae5d5098ada91c394bd6de8135223cf1b271c01c2a`, ledger 6362578 |
| Vault #2 fund 100 USDC | `77dcbd697e77148a03c4e91ad678589ce77a4d07e2b66a9b619a791206195e2c`, ledger 6362583 |
| Vault #2 init (by Will, Varial Wallet) | `40cb8386f0ea78f74a7a3a758980ef9e54ca41f3208cc8fa80ffc7bdb69c404c`, ledger 6362875 |
| Vault #2 set_guard (by Will, Varial Wallet) | `12b9a1f76be4ce0621a77dcb7ad6d0d9570bfee7da0bce269664981c4538066a`, ledger 6362877 |
| Vault #2 add_recipient (by Will, Varial Wallet) | `f81eb858dbdd7143ddb327651679bd6c16a91843b27c146b65828801d7a6fb69`, ledger 6362879 |
| First pay, 0.01 USDC (Vault #2, Will via the website (Varial Wallet)) | `24bdb5e4b66ab8576b6b1da4372ca996d7b129508ad54e10487f946f7e5624de`, ledger 6362892 |
| First $5 pay (Vault #2, Will via the website (Varial Wallet), $5 amount button) | `486c15f088c339281a334bab413c06a4b9caa2497ccb7f67d4d81c59c687cb3f`, ledger 6363037 |
| Pay $3 (Vault #2, Will via the website (Varial Wallet), $3 amount button) | `fecdc3ecdefbfde8020d3714e1a683f4cd03323d58bfddaa281b20f2db0e9b96`, ledger 6363114 |
| Pay $1 (Vault #2, Will via the website (Varial Wallet), $1 amount button) | `812bb56c968a7481ef2a1ca65be4de07d2c7cc6b07b03d52da8a76fcc18f1a55`, ledger 6363209 |
| Pay $5 (Vault #2, Will via the website (Varial Wallet), cap test 1 of 3) | `ddb2b019fddfde704d0399d06f5715675263937b2d664bb5320145772dbfbc1b`, ledger 6363384 |
| Pay $5 (Vault #2, Will via the website (Varial Wallet), cap test 2 of 3) | `5f20051cc38859f69c4cb2659cd119b9e447cb29c3393d8929c2768947e2c9d9`, ledger 6363388 |
| **Blocked $5 (Vault #2, daily cap — no tx, simulation only)** | `Error(Contract, #7)` `OverDailyCap` — 19.01 + 5 = 24.01 > 20 USDC; no Varial Wallet popup, nothing signed or submitted |
| Vault #7 fund 100 USDC | `117a33696dce21b6e9f5d5f018a659c2a027c0699fc18c380e0458e6bf1e3a52`, ledger 6353512 |
| Good pay, 5.00 USDC (Vault #7) | `97a5b45430e7abbbc488c415280850eb0b53989780b230ecc38dbb93e13ee45b`, ledger 6353513 |
| Recovery pay, 5.00 USDC (Vault #7) | `b91097b3755421203eefd0f0527343c5c9e8093f0b8270f9f9b00b5721415e72`, ledger 6353516 |
| Good pay, 0.01 USDC (Vault #7 demo replay) | `4f9d69f778e88b0eb335ae829f9fd77cc69fb796805f8c87b1fc6be35fffefd6`, ledger 6353541 |
| Recovery pay, 0.01 USDC (Vault #7 demo replay) | `32fae2385d2052466f8adc622d73056544a943f53670679ba5b86ef132bb0a08`, ledger 6353546 |
| Merchant live buy, 0.01 USDC (Vault #7) | `dca4224dcee2f23e223507eac529080d971db6f612db2f0d162101d74717a4a9`, ledger 6353553 |
| Vault #8 init | `776158750c4c3bdf010f17e83d33f536737e804f02ba62f3565c37035785149d`, ledger 6363513 |
| Vault #8 set_guard (band defaults $0.95–$1.05) | `927c2d26ce90ebac11c6d5870061ad47b7fcd1531747c47e8aae1b630d708544`, ledger 6363514 |
| Vault #8 add_recipient | `eea1bfbe9d747c28377be11b10607e82b820993a4b36da53eb9360e9a4fad65a`, ledger 6363515 |
| Vault #8 fund 100 USDC | `ad18cd33bba24d38534fe6233bc3ed0d729f166dc34ea67902c79b5952111eb6`, ledger 6363516 |
| Good pay, 5.00 USDC (Vault #8, band proof) | `976b9bc24f0ba60c6333ef99285fdaa61b07f68c6ee01dd56c85501ba7cb03f5`, ledger 6363518 |
| **Blocked $5 (Vault #8, out-of-band — no tx, simulation only)** | `Error(Contract, #12)` `PriceGuardBlocked` + `blocked:price`/`out_of_band` — band tightened to $0.90–$0.95, live price ~$0.9998 outside it while both feeds agreed; nothing signed or submitted |
| Vault #8 set_price_band restore ($0.95–$1.05) | `f79bad8661c301a073591a9f9b81d12101a9eced44f99d845323c0087831619c`, ledger 6363520 |
| Recovery pay, 5.00 USDC (Vault #8, band proof) | `5848fd29cf62961f33d98c788884bd833ead69ae4e42427255a72b6340b21d55`, ledger 6363521 |
| Vault #9 init | `e59ded9b374a7e854ee3fb34cb2727898b4126b1465bcbf1c7fd1a336b7e3644`, ledger 6364011 |
| Vault #9 set_guard (band defaults $0.95–$1.05) | `4631d050f2414419f778c92e8cf57ee62acd032ec4d3fe515c3b37baa689521f`, ledger 6364012 |
| Vault #9 add_recipient | `06fec04934636f74dcdedb3a7fafd60a333514d004bf44f3e240f5d3e6e8e342`, ledger 6364013 |
| Vault #9 fund 100 USDC | `593fe33df2c2cb189f59f7b47839ee777ec51c77c0c6485df9cf4f95f0e788d0`, ledger 6364014 |
| Grant agent (Vault #9, 1 USDC/tx, 5 USDC/day, 7-day expiry) | `7b5c754c65453dd051d9844ecf57952a7eb5614f67843ff4a12a26c30b394d65`, ledger 6364015 |
| Good agent pay, 1.00 USDC (Vault #9, signed by the agent key) | `c41a52df22bae842d50d8f54f1d388a8380bc58c5d0a3d204884c3bab7bd1cc2`, ledger 6364017 |
| **Blocked $5 (Vault #9, agent per-tx cap — no tx, simulation only)** | `Error(Contract, #15)` `AgentOverPerTxCap` + `blocked`/`agent_per_tx_cap` — agent tried $5 against a 1 USDC agent cap; nothing signed or submitted |
| Revoke agent (Vault #9) | `ec989c23249a610a26d5a707d942fd83217667b504770ac1ef40892632b19db5`, ledger 6364018 |
| **Blocked $1 after revoke (Vault #9 — no tx, simulation only)** | `Error(Contract, #13)` `AgentNotAuthorized` + `blocked`/`agent_not_authorized` — agent key revoked; nothing signed or submitted |
| Owner pay, 1.00 USDC (Vault #9, owner path untouched) | `bd2cb31e7a2b077828f4074fec41b9d3327f5fa7e529d8119ecc43b784c23d1a`, ledger 6364019 |
| Re-grant agent (Vault #9, same caps, new 7-day expiry) | `c6731541df28e11f31d12289bea7b67448433017a7aa55bec65b08e0e223810b`, ledger 6364028 |
| Agent pay via MCP (agent mode), 1.00 USDC (Vault #9) | `e519c863f77fa914027c750079d1ef6dd22f526673d696f24c9188dbf3e02ff9`, ledger 6364053 |
| Vault #10 init | `6c74fffb72d885f07fb1af330e157984b7e535f944a1fe86ebf95b3763198118`, ledger 6424288 |
| Vault #10 set_guard (band defaults $0.95–$1.05) | `b40fe3a95a8df147a41874b546908b4a8fe30e651f3c64f097d1669fa87fed11`, ledger 6424289 |
| Vault #10 add_recipient | `3315c67e2e1fa01e5f0c852a01c465c2290b37ebc9511943ded3bf120ec73f90`, ledger 6424290 |
| Vault #10 fund 100 USDC | `f490615c9155f21f4a256967cd6265dd6e1078e7a394e2bdfd13ee7ea1930416`, ledger 6424291 |
| Good pay, 5.00 USDC (Vault #10) | `569a042b21aba7ccfa86e64ae473f1b9bfae8ed567b37754be53d47d12ec8b26`, ledger 6424292 |
| **Blocked $5 (Vault #10, deviation tightened to 0 — no tx, simulation only)** | `Error(Contract, #12)` `PriceGuardBlocked` + `blocked:price`/`deviation` — guard tightened (tx `58204f31f6877812c40ceebd192d506171cbd364df62056882038614532c2100`, ledger 6424293), pay reverts; vault 95.00 USDC and merchant balance unchanged, verified before/after; nothing signed or submitted |
| Vault #10 restore guard (3600/43200/200) | `075ab5f4594f97fc85e9f4597189f03346418940190723e7397f59a24e83a36b`, ledger 6424294 |
| Recovery pay, 5.00 USDC (Vault #10) | `dd2ada037c325cbc4250fee0f902b36f63e82382fb05076ff2d9968bd82d3cdc`, ledger 6424295 |
| **"Try the guard" widget (website, simulation only — no tx hash)** | No wallet needed: any visitor runs a real simulation against the selected vault — Vault #9 Pay $1 would pass, Pay $25 blocked `Error(Contract, #6)`, Agent pay $1 would pass, Vault #2 Pay $1 blocked `Error(Contract, #7)` (spent 19.01/20 USDC). Verified live 21 Dec 2026; nothing signed or submitted, no on-chain receipt exists for a simulation. The band has no scenario button (Soroban simulates one operation at a time) — the card links the real Vault #8 band-block proof instead |
| Demo agent pay via MCP, 0.01 USDC (Vault #7) | `afdbb92cf2997f388e87ef74dd8e73c523d8fe7a2548f6bb85a4f747c1d2d54c`, ledger 6355064 |
| Merchant live buy, 0.01 USDC (Vault #5) | `ced7ddd3f6c13606f0ebf9dd896c6236e87e5f6b160b85f3400e2fbfaed33d1c`, ledger 6285340 |
| Good pay (Phase 3) | `f38c3945f9666dd67d564209cd0491bc34b7a5dfca9166272ffe8dac697070c2`, ledger 6285280 |
| Recovery pay (Phase 3) | `c35d337803905b045c091ac7a50a32ca7c5abd8f249ee3cb9ff40d212fe67362`, ledger 6285283 |
| Good pay (Phase 4 replay) | `00774f178f02e5f7b17fb6373c01115bffdafafd5617302ef17243501c973a6b`, ledger 6285351 |
| Recovery pay (Phase 4 replay) | `0bf371e77a49b2e62c78f63d18b8bbf645c339618198256a5eb48283b16b4592`, ledger 6285357 |

Blocked pays have no tx hash — a Soroban revert is never submitted. The
proof is the simulation error `HostError: Error(Contract, #12)`
(`PriceGuardBlocked`) plus the diagnostic `blocked:price` event. Full
receipts: `docs/PROGRESS.md`.

## How to run (for judges)

**Fastest path — the live website (no install):** https://guardorbit.vercel.app

1. Tap **"Log in as demo (test)"** — one tap, no typing. The demo account always starts empty (a fresh account, no vault), exactly like a new user.
2. Create your own vault from the page: connect Varial Wallet (testnet), get testnet funds from the on-page checklist, then 4 signatures (upload, create, init, set_guard), each simulated first.
3. Fund it with the Deposit button (20 USDC), add a recipient in the Allowlist section (with a note), and pay $1 / $3 / $5. Every pay is simulated first and signed in Varial Wallet; a blocked pay fails in simulation with a plain-words error and nothing is signed.
4. "Try the guard" on the same page runs real simulations with no wallet: Vault #9 Pay $1 would pass, Pay $25 is blocked `Error(Contract, #6)`, Vault #2 Pay $1 is blocked `Error(Contract, #7)` (daily cap).

### If a pay is blocked with `Error #12` while you test

That is the guard working, not a broken demo. A pay is refused
(`PriceGuardBlocked` — no transaction, nothing signed, no USDC moves)
when either price feed is stale, missing, or the two disagree by more
than 200 bps. Each feed has its own staleness bound — Reflector 1 hour,
RedStone 12 hours — and RedStone's testnet ticks arrive irregularly
(longest gap measured: ~8.4 hours), so a RedStone tick older than 12
hours can block a pay. The site states the reason in plain words, and
"Try the guard" shows which feed is stale and how old it is. Everything
else still works while a pay is blocked — demo login, create vault,
deposit, allowlist — and the demo video shows a good pay, a forced #12
block, and a recovery pay. If you hit a #12, wait for the next RedStone
tick (usually within hours) and retry; the block is the product, not a
failure of it.

The owner dashboard is at `/dashboard.html` (login test / guardorbit): balance, caps, live oracle prices, per-payment memo form, agent keys, blocked events, allowlist.

**Local path (for the code):** Rust 1.91+ (tested 1.100.0), Stellar CLI 30+ (build only), Python 3.12 with `stellar-sdk` 17.0.2.

```sh
cargo test            # 50/50 unit tests; 127/127 total incl. merchant 21/21, dashboard 33/33, agent-connector 23/23
stellar contract build

# One-command demo (good pay → forced block → recovery pay, audit-logged):
/tmp/stellar-venv/bin/python scripts/demo-replay.py

# Live dashboard (local copy):
python3 dashboard/serve.py            # http://127.0.0.1:8123/index.html

# Demo merchant (settles through the vault's guarded pay):
python3 merchant/server.py            # http://127.0.0.1:8000/
python3 scripts/merchant-buy.py       # POST /buy + Horizon verification
```

Full instructions: `docs/RUN.md`. Demo script: `docs/DEMO_SCRIPT.md`.
Demo video: **recorded and uploaded 26 Dec 2026** — https://youtu.be/OlONvrFIufo (Unlisted; the Dec 17 recording, `docs/demo/demo-screen-recording.mp4`, 103 s, is stale and superseded). The video shows the current product on the live website (demo login, create vault, deposit, $1 pay). Post text: `docs/YOUTUBE_POST.md`.

## Submission requirements checklist

| Requirement | Status | Evidence / note |
|---|---|---|
| Public GitHub/GitLab/Bitbucket repo | **MET** | Public repo https://github.com/willdinata/guard-orbit, branch master, HEAD `e86628c` (26 Dec 2026). |
| Runs on Stellar testnet/mainnet, with contract IDs and tx hashes | **MET** | Vault #7 on testnet + 8 settled tx hashes above (deploy, fund, 2× 5 USDC pays, demo replay 2× 0.01 USDC pays, merchant buy); Vault #5 history kept; `docs/PROGRESS.md`. |
| Clear run instructions | **MET** | README one-command demo + `docs/RUN.md` + `docs/DEMO_SCRIPT.md`. |
| Working product | **MET** | Live vaults, merchant, dashboard, replay — proven on testnet 17 Dec 2026; live website with create-vault, SAC deposit, live allowlist and demo login proven from a phone 21 Dec 2026; reload-on-every-transition 25 Dec 2026. |
| Demo video (optional) | **DONE** | Recorded and uploaded 26 Dec 2026 — https://youtu.be/OlONvrFIufo (Unlisted). Shows the current product on the live website. Post text: `docs/YOUTUBE_POST.md`. |
| Only work done 14–29 Dec 2026 counts | **MET** | All work 17–26 Dec 2026 (Phases 1–7, website, create-vault, deposit, review fixes, brand clean-up, SDK swap). |
| Testnet only, no real funds | **MET** | Stated in README; no mainnet use anywhere. |

## Before submitting (Will's steps)

1. Repo is public at https://github.com/willdinata/guard-orbit (HEAD `e86628c`) — no push needed.
2. Demo video — DONE 26 Dec 2026: recorded and uploaded as Unlisted, https://youtu.be/OlONvrFIufo (post text: `docs/YOUTUBE_POST.md`).
3. Decide the open product questions: (a) Independent code-review fix #1 (checked_mul) — DONE 25 Dec 2026 (Vault #10 proven, website deploys 0.6.1); (b) website-review Low findings #2/#3/#4 — DONE 25 Dec 2026 (legacy fallback dropped, gate warning added, allowlist pre-check live).
4. Submit on DoraHacks **26 Dec 2026** (Will's plan, moved up from 27 Dec) — before the **29 Dec 2026, 20:00 UTC** deadline (30 Dec 03:00 WIB). Do not leave it to the last hour; the demo replay needs daily-cap headroom on Vault #7 (20 USDC/day, resets daily).
5. Confidentiality (open since 21 Dec): the repo and site are already public. Video visibility DECIDED 26 Dec 2026 — Unlisted. Remaining: whether the demo account stays on the site.
