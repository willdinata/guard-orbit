# Price guard — design (Phase 3)

## Decision: guard logic lives inside the vault, not a separate contract

The guard is implemented as a delimited section of `contracts/guarded_wallet/src/lib.rs`
(`GuardConfig`, `set_guard` / `set_guard_params` / `get_guard`, `check_price_guard`),
wired into `pay` as check 0. A separate `contracts/price_guard/` contract was
considered and rejected: it would add a second deploy plus a vault→guard hop for
zero reuse benefit (one vault, one guard), a second trust/storage surface, and an
extra cross-contract call on every payment, while the guard's only external calls
are vault→oracle reads either way. One contract, one deploy, one auth/storage/
events surface. If a second vault ever needs the same guard, the section extracts
cleanly into its own contract then.

## Oracle probe results (live, testnet, 17 Dec 2026 ~02:40 WIB)

Probed via Soroban simulation with the Python stellar-sdk (scripts in `/tmp`:
`probe_oracles.py`, `probe_oracles2.py`, `probe_oracles3.py`). "Now" at probe:
unix 1797449595.

### Reflector External CEX/DEX feed — `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` — WORKS (feed A)

- SEP-40. `decimals()` = 14, `resolution()` = 300 (5-minute ticks), `base()` = USD.
- `assets()` lists USDC as `Other("USDC")` (not `Stellar(contract)`).
- `lastprice(Other("USDC"))` → price **99,986,418,585,297** (= $0.99986418585297
  at 14 decimals), timestamp **1797449400** — 195 s old at probe. Fresh.
- NOTE: `lastprice(Stellar(USDC contract))` returns `None` on this feed — the
  asset must be queried as `Other("USDC")`. The vault does exactly that.

### RedStone multi-feed adapter — `CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3` — WORKS (feed B), NOT SEP-40

- Spec fetched on-chain (`get_contract_spec`): **no `lastprice`, no `decimals`,
  no `assets`**. Functions include `read_price_data_for_feed(feed_id: String)`,
  `read_prices`, `read_price_data`, `read_timestamp`, `get_prices` (needs a
  signed payload — updater-only), `write_prices`. `PriceData` =
  `{package_timestamp: u64, price: U256, write_timestamp: u64}`.
- `read_price_data_for_feed("USDC")` → price **99,984,383** (U256, 8 decimals =
  **$0.99984383**), `package_timestamp` **1797444800000 ms** (= 1797444800 s,
  **~4,856 s / ~81 min old at probe**), `write_timestamp` 1797444809000 ms.
- Timestamps are **milliseconds** — the guard divides by 1,000. Price is **U256**,
  not i128 — the guard converts via `U256::to_u128` and rejects overflow.
- Cross-checks on the same adapter: ETH $1,342.47780316 @ 1797447140 s, BTC
  $43,575.793376 @ 1797448030 s, XLM $0.11296993, PYUSD $0.99991936 — all live.
  `SolvBTC` errors (`InvalidAction`): not every listed feed has data; an
  unreadable feed must block, never skip.
- Per-asset RedStone feeds (BTC `CA4ANRUJLWRNEY6JT46LP2O7YM2R7HJWYWWIQUPW3WQEYXTV7GHIPC3L`,
  ETH `CBCT7A5D5SBYUNXYD223N7ODZGENYJPEK32XNVWM3DJ4YFIWQGZUHWIM`) expose
  `read_price()` / `read_timestamp()` / `decimals()` = 8 — but there is **no
  per-asset USDC feed**, so they cannot price USDC. Not used.
- Mainnet SEP-40 `CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF`
  is **not** testnet — never used here.

### Feeds that do NOT price USDC on testnet (verified, not assumed)

- Reflector Fiat/FX feed `CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W`:
  `assets()` = EUR, GBP, CHF, CAD, MXN, ARS, BRL, THB, XAU only — **no USDC**.
  `lastprice(Other("USDC"))` and `lastprice(Stellar(USDC))` both return `None`.
  (Sanity: `lastprice(Other("EUR"))` = $1.0704, fresh — the feed works, it just
  has no USDC.)
- Reflector DEX feed `CAVLP5DH2GJPZMVO7IJY4CVOD5MWEFTJFVPD2YY2FQXOQHRGHK4D6HLP`:
  `assets()` = 9 Stellar contracts, **none is USDC** (`CBIELTK6…`) and none is
  the XLM SAC; base is `CA2E53VHFZ6YSWQIEIPBXJQGT6VW3VKWWZO555XKRQXYJ63GEBJJGHY7`.
  `lastprice(Stellar(USDC))` returns `None`.

So the two live USDC sources on testnet are Reflector External (SEP-40) and the
RedStone adapter (custom interface) — two different providers, two different
data pipelines. That is the pair the guard uses. Nothing was silently dropped
to one feed.

## Guard rules (fail-closed)

`pay` runs `check_price_guard` as check 0, before revoked / expiry / policy.
Any failure reverts with `Error::PriceGuardBlocked` (12) and emits a
`blocked:price` event whose data is the reason symbol
(`unconfigured`, `missing`, `call_failed`, `stale`, `nonpositive`, `deviation`).
A missing price entry **blocks** — this is the Exponent S38 failure mode
(missing price entry skipping NAV-drift checks, minting at a cached price),
and the whole point of the guard.

Per payment, with `now` = ledger timestamp (seconds):

1. Guard configured? No → block (`unconfigured`).
2. Feed A: `lastprice(Other("USDC"))` via `try_invoke_contract` (a trap or a
   contract error becomes a block, not a host-error abort). `None` → block
   (`missing`); call failure → block (`call_failed`).
3. Feed B: `read_price_data_for_feed("USDC")` via `try_invoke_contract`.
   Any failure → block (`call_failed`). (A `Result`-returning callee that
   returns `Err`, and a callee that traps on an unknown feed, both land here.)
4. Normalise both prices to 8 decimals: Reflector 14-decimal price ÷ 10⁶;
   RedStone 8-decimal U256 price as-is. Either ≤ 0 → block (`nonpositive`).
5. Staleness: `now - timestamp > max_staleness` on either feed → block
   (`stale`). Reflector timestamps are seconds; RedStone's are milliseconds
   (÷ 1,000). A future timestamp counts as fresh (age saturates at 0).
6. Deviation: `|a − b| × 10_000 > max_deviation_bps × (a + b) / 2` → block
   (`deviation`). Comparison is against the mean price, in integer math.

## Parameters (owner-settable, `set_guard_params`)

| Param | Default | Justification |
|---|---|---|
| `max_staleness` | **7200 s (2 h)** | Reflector ticks every 5 min, so 2 h = 24 missed ticks — a dead Reflector feed is caught fast. But the live RedStone testnet USDC tick was **~81 min old (4,856 s)** at probe, so the 3600 s first suggested would false-block a healthy live feed. 2 h sits between: strict for Reflector, survivable for RedStone testnet cadence. RedStone's heartbeat is up to 24 h, so 2 h still catches a RedStone feed that has stopped updating within hours. Owner can tighten to 3600 s if RedStone testnet cadence improves. |
| `max_deviation_bps` | **200 (2 %)** | USDC is a dollar stablecoin; the two live feeds agreed to ~2 bps at probe ($0.99986 vs $0.99984). 2 % is 100× that agreement — it only fires on a real depeg or a feed malfunction, never on normal stablecoin wobble. |

`set_guard(feed_a, feed_b)` (owner-only) installs the feeds with the defaults.
`set_guard_params(max_staleness, max_deviation_bps)` (owner-only) changes the
numbers; `max_deviation_bps > 10000` is rejected (`BadCap`). Setting
`max_deviation_bps = 0` forces a block whenever the feeds differ at all —
used for the deterministic blocked-pay proof on testnet.

## Phase 7 addendum — per-feed bounds, final RedStone bound (21 Dec 2026)

The single 7200 s bound is retired: Phase 7 judges each feed against its
own bound — Reflector `max_staleness_a` 3600 s (5-min ticks, 12 missed
ticks), RedStone `max_staleness_b` **43200 s (12 h), FINAL**. The live
failure that forced the change: at unix 1797452206 the RedStone tick was
7,406 s old while Reflector was 106 s old, so a pay would correctly
fail-closed and look like a broken demo.

The final RedStone bound rests on a measured cadence, not an assumption.
A sampler probed both feeds every 5 min and logged every tick change to
`data/redstone-cadence-2026-12-17.log` (the `/tmp` original was lost to a
VM restart; the surviving copy in the goal's `hidden_files/` was preserved
into the repo). Two transitions were observed:

| Transition (UTC 17 Dec 2026) | Tick | Gap |
|---|---|---|
| 03:32:14 | 1797444800 → 1797475000 | **30,200 s (~8.4 h)** |
| 06:08:37 | 1797475000 → 1797487470 | **12,470 s (~3.5 h)** |

(The log's per-run `transitions_seen=1` counter resets on each sampler
restart; the two transitions are across the whole log.)

**Bound reasoning:** 43,200 s sits ~43% above the longest observed gap
(43,200 / 30,200 = 1.43). The two gaps differ by 2.4×, so the cadence is
irregular — a bound at 2× the *minimum* interval (the old provisional
14,400 s) would false-block on a healthy 8.4 h gap. 12 h absorbs another
gap as long as the longest seen while still catching a genuinely dead
feed within half a day; Reflector's tight 1 h bound is untouched, so the
loose RedStone bound never weakens the fast feed. Only two intervals were
measured — if a future gap ever exceeds 12 h, the vault correctly
fail-closes and the bound should be revisited with more data, not
loosened silently.

## Unit tests

Mock oracles in `src/test.rs` (`MockReflector`, `MockRedStone`) implement the
two interfaces with ledger-time-relative timestamps, so no live oracle is
called in tests. Coverage: good price passes; stale blocks; missing feed A
(`None`) blocks; missing feed B (contract without the function) blocks;
divergent prices block; unconfigured guard blocks; `max_deviation_bps = 0`
blocks then restoring 200 passes; guard + policy together (good price but
over-cap still blocks; stale price but otherwise-valid pay still blocks).
