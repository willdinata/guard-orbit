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
(`unconfigured`, `missing`, `call_failed`, `stale`, `nonpositive`,
`deviation`, `out_of_band`).
A missing price entry **blocks** — the failure mode is a missing price entry
skipping the checks and settling at a cached price, and the whole point of
the guard is to refuse exactly that.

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
7. Absolute band (Phase 3c): either normalised price outside
   [`min_price`, `max_price`] → block (`out_of_band`). Bounds are
   inclusive; the band is disabled when both ends are 0
   (`set_price_band(0, 0)`).

## Parameters (owner-settable, `set_guard_params`)

| Param | Default | Justification |
|---|---|---|
| `max_staleness` | **7200 s (2 h)** | Reflector ticks every 5 min, so 2 h = 24 missed ticks — a dead Reflector feed is caught fast. But the live RedStone testnet USDC tick was **~81 min old (4,856 s)** at probe, so the 3600 s first suggested would false-block a healthy live feed. 2 h sits between: strict for Reflector, survivable for RedStone testnet cadence. RedStone's heartbeat is up to 24 h, so 2 h still catches a RedStone feed that has stopped updating within hours. Owner can tighten to 3600 s if RedStone testnet cadence improves. |
| `max_deviation_bps` | **200 (2 %)** | USDC is a dollar stablecoin; the two live feeds agreed to ~2 bps at probe ($0.99986 vs $0.99984). 2 % is 100× that agreement — it only fires on a real depeg or a feed malfunction, never on normal stablecoin wobble. |
| `min_price` / `max_price` | **$0.95 / $1.05** (95,000,000 / 105,000,000 at 8 decimals) | Absolute band (Phase 3c): USDC's true price is known to sit near $1, so a price outside $0.95–$1.05 is wrong no matter how much the feeds agree. 25× wider than the observed ~2 bps wobble, 5× tighter than a 10% depeg. Owner-tunable via `set_price_band`; (0, 0) disables it. |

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

## Phase 3c addendum — absolute price band (21 Dec 2026)

**The hole it closes.** The deviation check is relative: it only sees
the two feeds disagreeing. If BOTH feeds report the same wrong price —
both $0.85 while the true price is $1.00 — deviation is 0 and the guard
passes it (SWOT weakness #4). The band is the absolute check: either
normalised feed price outside [$0.95, $1.05] blocks with reason
`out_of_band` (same error #12, same `blocked:price` event), checked
after the deviation check. Bounds are inclusive; `set_price_band(0, 0)`
disables the band explicitly. `set_guard` installs the $0.95–$1.05
defaults; `set_guard_params` is unchanged (3 args) and `set_price_band`
is a separate owner-only function, so the website's setup flow keeps
working. Version `guarded-wallet 0.5.0 phase-3c-price-band`. Old vaults
run old wasm — no migration, no config change to Vault #2 or #7.

**Why $0.95–$1.05.** The live feeds agreed to ~2 bps at every probe, so
the band is 25× wider than normal wobble and still 5× tighter than a
10% depeg. A stablecoin's true price is known (~$1), which is what
makes an absolute check legitimate here — it would not make sense for a
volatile asset, where no true price is known in advance.

**Live proof — Vault #8** (`CBXTFSOQHWCMAYGKKVILLIRMYOLJIH2Z5T66MYAVONG3XGRBEDDHNVIB`,
0.5.0, caps 5/20 USDC, funded 100 USDC after a DEX swap of 100 USDC
for 45.6953385 XLM, tx `ebb153f6…`, ledger 6363509): good pay $5
(`976b9bc2…`, ledger 6363518) with Reflector $0.99979315 (38 s old) and
RedStone $0.99979946 (15,728 s old), both inside the band; forced block
by tightening the band to $0.90–$0.95 (`e5b806da…`, ledger 6363519) —
the live ~$0.9998 price is outside it while both feeds agree, and the
pay simulation reverts #12 with `blocked:price` / `out_of_band` (no tx
hash for a revert); restore to $0.95–$1.05 (`f79bad86…`, ledger 6363520);
recovery pay $5 (`5848fd29…`, ledger 6363521). Final: vault 90.00 USDC,
spent 10.00/20 USDC, merchant 39.14 USDC. Full script:
`scripts/phase8-price-band-proof.py`.

**Chainlink research — a third feed exists on testnet (verified live,
21 Dec 2026).** Chainlink Data Feeds are on Stellar testnet behind ONE
proxy contract, `CBUF6IADAWPWIDWRTHJNINKXHG2UTIQ6TU2F2HRAXWAI7OT3KJPKK6O4`,
with feeds selected by 32-byte `data_id` via
`latest_round(data_id, decimals)` → `Round { answer: I256, round_id,
timestamp }` (docs.chain.link/data-feeds/stellar). USDC/USD
`data_id` `01a80ff216000332000000000000000000000000000000000000000000000000`,
read live via Soroban simulation 21 Dec 2026 08:16 UTC: **$0.99983542,
round 96, timestamp 1797796964, age 44,009 s (~12.2 h)** — agrees with
Reflector ($0.99972632) and RedStone ($0.99979946) to ~1 bp, so the feed
is live and correct. But it is SLOW: the 24 h heartbeat (per Stellar's
own Chainlink guide) means a median-of-3 would need a ~24 h+ staleness
bound for this feed, and round 96 shows it ticks roughly daily on
testnet. Median-of-3 is therefore a real follow-up (interface known,
feed live), NOT implemented here.

**Honest limit of median-of-3, stated before anyone builds it:** a
median does NOT fix the both-wrong-together case. With two feeds at
$0.85 and Chainlink at $1.00, the sorted values are [0.85, 0.85, 1.00]
and the median is $0.85 — the wrong price still wins. Median protects
against exactly ONE wrong feed (which the deviation check already
blocks, by refusing to pay at all); the band is what catches two
agreeing wrong feeds. The two mitigations are complementary, not
interchangeable: the band buys correctness against joint error, a third
feed would buy availability (pay on with 2 good feeds when 1 is bad)
and one more independent source to disagree with.

## Unit tests

Mock oracles in `src/test.rs` (`MockReflector`, `MockRedStone`) implement the
two interfaces with ledger-time-relative timestamps, so no live oracle is
called in tests. Coverage: good price passes; stale blocks; missing feed A
(`None`) blocks; missing feed B (contract without the function) blocks;
divergent prices block; unconfigured guard blocks; `max_deviation_bps = 0`
blocks then restoring 200 passes; guard + policy together (good price but
over-cap still blocks; stale price but otherwise-valid pay still blocks).
Phase 3c band tests (8): both feeds at $0.85 block (`out_of_band` — the
SWOT scenario); defaults are $0.95–$1.05 and a good price passes; one feed
at $1.06 / $0.94 blocks while deviation passes; exactly $0.95 and exactly
$1.05 pass; one unit outside either bound blocks; disabled band (0, 0)
does not block; `set_price_band` rejects min ≥ max and half-disabled
bands, and a valid wider band takes effect. The Python mirror
`scripts/guard_data.py::guard_would_block` carries the same band check
(optional params, skipped for old vaults) with 3 dashboard tests.
