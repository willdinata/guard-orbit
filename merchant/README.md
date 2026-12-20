# Demo merchant — Guarded Agent Wallet (Phase 4a)

A demo HTTP merchant that sells one item for **0.01 testnet USDC** and settles
each sale through vault #7's guarded `pay` on Stellar testnet. Python stdlib
only (`http.server`); no new dependencies.

## How to run

```sh
python3 merchant/server.py            # http://127.0.0.1:8000/ (PORT env to change)
```

Then:

```sh
curl http://127.0.0.1:8000/status     # item, price, vault/merchant, guard params
curl -X POST http://127.0.0.1:8000/buy
# or, with Horizon verification of the payment:
python3 scripts/merchant-buy.py
```

Open `http://127.0.0.1:8000/` in a browser for the item page (with a Buy button).

## The buy flow

1. `POST /buy` (optional JSON body `{"amount": 100000}`; empty body = the
   listed price). **Pre-chain validation first:** only exactly 100,000
   smallest units (0.01 USDC) is accepted. A wrong amount, or an amount over
   the per-tx cap (500,000), is refused with HTTP 400 and **zero chain
   calls**. A best-effort `get_spent_today` read also refuses pre-chain if
   the pay would breach the daily cap (1,000,000); if that read itself
   fails, the vault still enforces the cap on-chain — nothing is loosened.
2. The server calls the vault's `pay` via the existing
   `scripts/testnet-invoke.py` pattern (same signer, same identity as the
   Phase 1–3 proofs). The vault runs check 0 — the Reflector + RedStone
   price guard — then revoked / expiry / allowlist / caps.
3. On success the server verifies the tx on Horizon (ledger + `successful`)
   **before** answering. The response carries the real tx hash and ledger.
4. On a block the response is HTTP 402 with `outcome: "blocked"`,
   `tx_hash: null`, and the vault's real revert reason — e.g.
   `PriceGuardBlocked` (contract error #12) with the guard reason symbol
   (`stale` / `deviation` / `missing` / …) in `detail`. A Soroban revert is
   never submitted, so a blocked pay correctly has **no** tx hash; the
   simulation error + diagnostic event is the proof. Nothing is swallowed
   into a generic error.

Response shape (`POST /buy`):

```json
{"outcome": "settled", "tx_hash": "<64-hex>", "ledger": 6285340,
 "reason": null, "amount": 100000, "amount_usdc": "0.01",
 "recipient": "GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX",
 "vault": "CDGSYZ72HPEUFCJH2W7FWUN4K3S4YZXTUG6YZ2NF4YQVRH5FHOQYVVOP",
 "guard": {"max_staleness_a": 3600, "max_staleness_b": 43200, "max_deviation_bps": 200},
 "policy": "per_tx_cap=50000000 daily_cap=200000000 spent_today_before=100000000"}
```

Blocked: same shape with `outcome: "blocked"`, `tx_hash: null`,
`ledger: null`, `reason` = the contract error name, `detail` = the raw
revert/diagnostic text.

## Live proof (testnet, 17 Dec 2026)

One real buy, run through this merchant (`scripts/merchant-buy.py`):

- **Tx hash:** `ced7ddd3f6c13606f0ebf9dd896c6236e87e5f6b160b85f3400e2fbfaed33d1c`
- **Ledger:** 6285340, `successful: true` (Horizon-verified)
- **Merchant USDC:** 0.0400000 → **0.0500000** (Horizon-verified)
- **Vault #5:** balance 0.9800000 → 0.9700000, `spent_today` 200,000 → 300,000
  (0.03 USDC of the 0.10 USDC daily cap used; 7 more 0.01 USDC pays fit today)
- Vault #5, owner `GAFTPVWPFLWUAL756QKERBHZ57MS2BK3GJH34ZYGPOWIF4CZLXUA4SJ3`,
  merchant `GDUHAVEEHVSOIRVLD3ZVD7RRRS6JNDPN5DRRUHOF3RAWZPMHMLM4WNKX`,
  USDC `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA`.

## What is real vs simulated / simplified

**Real:** the USDC movement. Every settled buy is a real vault `pay`
invoke-host-function transaction on Stellar testnet, signed by the vault
owner, with the on-chain price guard (Reflector + RedStone), allowlist,
per-tx cap and daily cap all enforced by the contract — and the tx hash /
ledger / merchant balance are verified against Horizon, not asserted by
the server.

**Simplified (not a real x402/MPP integration):** the HTTP layer is a plain
`POST /buy` that triggers the vault pay server-side. It is NOT a spec
x402 `402` flow and NOT an MPP Charge flow, and it does not claim to be.

Why not, after reading the real docs
([x402](https://developers.stellar.org/docs/build/agentic-payments/x402),
[MPP](https://developers.stellar.org/docs/build/agentic-payments/mpp)):

- Both protocols settle by a **direct Soroban SAC `transfer` from the
  payer's own account** to the recipient — x402 via a facilitator
  (`/verify` + `/settle`, e.g. OpenZeppelin's
  `https://channels.openzeppelin.com/x402/testnet`, which needs a web-
  generated API key) and MPP Charge via the `@stellar/mpp` Node.js SDK
  (client signs the SAC transfer, server simulates + broadcasts).
- A direct SAC transfer **bypasses this vault entirely**: no `pay()`
  call, so no price guard, no allowlist, no per-tx/daily caps. Routing
  the demo through x402/MPP as specified would have silently dropped
  every protection the vault exists to provide.
- Making a real x402/MPP client pay *through* the vault would need a
  custom flow (client signs a Soroban auth entry invoking vault `pay`,
  facilitator/server broadcasts that invocation) — no such facilitator
  or SDK path exists off the shelf, and it would need Node.js packages
  (`@x402/stellar`, `@stellar/mpp`) plus a facilitator API key, outside
  this demo's stdlib-only Python scope.

So this merchant keeps the settlement honest: the guarded vault is the
payer, and the HTTP layer is labelled a demo trigger, not a protocol
implementation. A future step could add a real MPP Charge *challenge*
(`402` + payment headers) whose settlement is the vault `pay` — that is
a protocol extension, not something to fake by relabelling this endpoint.

**Also simplified:** the demo has no buyer authentication — anyone who can
reach the server can trigger a vault pay (up to the vault's caps). That is
fine for a local testnet demo and is exactly what the caps + guard bound;
do not expose it publicly.

## RedStone staleness caveat

The guard's per-feed staleness bounds are Reflector 3,600 s (1 h) and
RedStone 43,200 s (12 h, final — measured 17 Dec 2026: two tick
transitions, gaps 30,200 s and 12,470 s). At the live buy above, the
pay succeeded — both feeds were inside their bounds. But if a demo runs when
a feed is older than its bound, the vault **correctly fail-closes**:
`pay` reverts with `PriceGuardBlocked` / `stale`, the merchant returns
HTTP 402 with that reason and no tx hash, and no USDC moves. That is the
guard working, not a bug. Wait for a fresh RedStone tick, or loosen
`max_staleness` via `set_guard_params` and say so — never silently.

## Tests

```sh
python3 -m unittest discover -s merchant -v   # 21 tests, stdlib only, no chain calls
```

Covered: exact 0.01 USDC charge only; wrong / zero / negative / non-integer
amounts refused; over-per-tx-cap refused; amount at the cap but not the
price refused; refused requests make **zero** chain calls; daily-cap
breach refused before `pay`; blocked pay returns the visible revert
reason (`PriceGuardBlocked` + `deviation`) with `tx_hash: null`; a pay
that prints no tx hash is never counted as settled; settled response JSON
shape; HTTP endpoints (`GET /`, `GET /status`, `POST /buy`, 404).

## Files

- `merchant/server.py` — the merchant (stdlib only).
- `merchant/test_server.py` — the tests above.
- `scripts/merchant-buy.py` — CLI buy client with Horizon verification.
