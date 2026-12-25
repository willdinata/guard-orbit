# Website — Guard Orbit

Static wallet-style page for the project: one centered wallet card with the
live vault balance, limits, allowlist, activity, and the price guard.
Plain HTML + CSS + JS, no backend, no secrets, no keys. Four vaults, with a
selector in the Pay section (default: Vault #2, Will's own Varial Wallet vault):
Vault #2 (`CBPNHMCBKJ7B4MZER7ZPASNWVCFJZNFFH3MNEME2VXN4XQKIY6YCNC2Z`,
owner `GCN4…SLZ`), Vault #7 (`CDGSYZ72HPEUFCJH2W7FWUN4K3S4YZXTUG6YZ2NF4YQVRH5FHOQYVVOP`,
owner `GAFT…SJ3`), Vault #8 (`CBXTFSOQHWCMAYGKKVILLIRMYOLJIH2Z5T66MYAVONG3XGRBEDDHNVIB`,
owner `GAFT…SJ3`, `guarded-wallet 0.5.0` with the absolute price band
$0.95–$1.05) and Vault #9 (`CDGU6FRRCWBASPUKLOHJZAB4COFJWIPOQTYCAT7QZYHFQSLAKVMJHT3K`,
owner `GAFT…SJ3`, `guarded-wallet 0.6.0` with per-agent session keys — the
demo agent `GDEK…YZXH`, 1 USDC/tx, 5 USDC/day, 7-day expiry, shown
read-only). The balance card, limits, activity, guard line, and contract
version all follow the selected vault. The live Activity feed labels
`agent_pay` / `grant_agent` / `revoke_agent` calls and merges the agent
account's ops, so agent-signed pays show up too. The website's Pay
stays owner-only via Varial Wallet (Varial Wallet holds the owner key, not the
agent key) — there is no agent-pay button, and the agent section says so.

## Signing bundle — no CDN at runtime

`soroban.js` is the source; `soroban.bundle.js` is what the page loads.
`create-vault.js` is the source for the self-serve deploy flow;
`create-vault.bundle.js` is what the page loads for it. Both bundles are
built with esbuild and contain `@stellar/stellar-sdk`
(17.5.0) + `@stellar/varial-sdk` (7.0.0) — no esm.sh import at runtime.
This was the fix for 21 Dec 2026, when the esm.sh imports failed to load
on Will's phone over slow LTE within the page's 10s watchdog and the
Connect button was dead. The watchdog now says "still loading" at 60s
and only reports failure at 180s.

Rebuild after any edit to `soroban.js` or `create-vault.js`:

```sh
sh website/build-bundle.sh   # from the repo root
```

It installs the pinned packages once into `/tmp/guarded-bundle-build`,
bundles both sources, and fails if either output still references esm.sh. Commit the
rebuilt bundles with the source change. Verified: the bundles import
cleanly in Node with DOM stubs (`__guardedPayReady === true`,
`__guardedCreateVaultReady === true`)
and serve 200 from a local server with all other site files.

## Pay (Varial Wallet, testnet, owner only) — `soroban.js`

The page has a real Pay flow: connect Varial Wallet, pick an amount
($1 / $3 / $5 USDC — 0.01 USDC was too small, changed 21 Dec 2026 at
Will's word), and if the connected address is the selected vault's
owner, pay that amount to the merchant through the vault's guarded
`pay` — built with `@stellar/stellar-sdk`, simulated first, signed in
Varial Wallet (`@stellar/varial-sdk` 7.0.0), submitted to Soroban
testnet RPC, with the real tx hash or the real revert/auth error
shown. $5 is the per-tx cap, so every choice fits the policy.

Owner-only is not a UI choice — the contract requires the owner's
signature (`owner.require_auth()`), so a visitor's Varial Wallet address
cannot pay from the selected vault; the page says so plainly instead of
showing a fake pay button. Without Varial Wallet installed, the page says
so too. Verified: the JS tx-construction + simulation path was proven
in Node with the same SDK calls (tx builds, simulate returns no error,
ledger 6355093 for Vault #7). The Varial Wallet extension handshake itself
was NOT testable in this VM (no extension exists there) — try it in a
real browser with Varial Wallet installed.

## Try the guard — no signing needed (`soroban.js`, "Try the guard" card)

Any visitor — including a judge with no Varial Wallet installed — can run a
real simulation against the selected vault and see the guard decide.
Scenarios: **Pay $1**, **Pay $5**, **Pay $25** (simulated `pay` with the
vault owner as source) and, on Vault #9 only, **Agent pay $1** (simulated
`agent_pay` with the agent as source). Every run first re-reads live
state (config, guard, spent_today, balance, agent key, both feed
prices), so the verdict is current, never stale. The result shows the
real simulation error in plain words (e.g. `Error(Contract, #6)` +
`blocked`/`per_tx_cap` → "the amount exceeds the per-transaction cap")
with the blocked reason read from the simulation's own `blocked` event
— for the price guard, the reason symbol (`stale`, `deviation`,
`out_of_band`, …) comes from the `blocked:price` event's data.

Simulation only: the invocation is built exactly as a real pay would
be (same vault, same source account), simulated with
`server.simulateTransaction()`, and never assembled, signed, or
submitted. The try-guard code path never calls Varial Wallet (no
`isConnected` / `requestAccess` / `getAddress` / `signTransaction`) and
never calls `sendTransaction` — asserted by `scripts/test-try-guard.mjs`.
A blocked simulation has no tx hash: a Soroban revert is never
submitted.

The absolute band has NO scenario button, deliberately: Soroban only
simulates single-operation transactions (a 2-op `set_price_band` + pay
is rejected by the RPC with "Transaction contains more than one
operation", verified live 21 Dec 2026), so a band change + pay cannot
be simulated together. The card links the real on-chain Vault #8
band-block proof instead (band tightened to $0.90–$0.95, tx
`e5b806da…`, ledger 6363519 → pay blocked #12 / `out_of_band` →
band restored, tx `f79bad86…`, ledger 6363520) — never a fabricated
band-block result.

Verified live 21 Dec 2026 (~16:27 WIB, Reflector $0.99978311 age 175 s,
RedStone $0.99979946 age 19,765 s, deviation 0 bps): Vault #9 Pay $1
would pass; Vault #9 Pay $25 blocked #6; Vault #9 Agent pay $1 would
pass; Vault #2 Pay $1 blocked #7 (spent 19.01/20 USDC — a $1 pay
honestly does not fit). See `scripts/test-try-guard.mjs` (Node DOM-stub
smoke test, 21 checks) and `docs/PROGRESS.md`.

## Setting up Vault #2 (owner only) — “Set up this vault”

Vault #2 is deployed and funded (100 USDC) but uninitialized: `init`
calls `owner.require_auth()`, so only Will himself can initialize it —
the deployer cannot do it for him (proven by simulation: the same init
simulated from the deployer returns an auth entry for Will's address,
`GCN4…SLZ`). On the website, with Vault #2 selected and connected as
its owner, the “Set up this vault” button runs init + set_guard +
add_recipient — each simulated first, then signed in Varial Wallet (3
signatures) and submitted. Until then Vault #2 cannot pay at all: its
guard is unconfigured, so every pay fails closed with Error #12
(also proven by simulation, source = Will).

## Create your own vault — “Create my vault” (`create-vault.js`)

Any visitor can deploy their own vault from the website — no CLI, no
deployer key, no asking Will. Connect Varial Wallet (testnet, fail-closed
network check, same as Pay), and the page reads the visitor's testnet
XLM live from Horizon: under ~1 XLM it shows the friendbot link
prefilled with their address instead of a button that would fail.
“Create my vault” then runs 4 signatures, each simulated first:

1. `uploadContractWasm` — the wasm is fetched from this site
   (`website/guarded_wallet.wasm`, the tracked 0.6.0 build) and checked
   against its embedded SHA-256 before anything is built.
2. `createCustomContract` — the new contract address is read from the
   simulation's own return value, never derived locally or guessed.
3. `init` — owner = the visitor, testnet USDC, caps 5 / 20 USDC,
   1-year expiry.
4. `set_guard` — Reflector + RedStone; the contract installs its
   defaults (3600 / 43200 s, 200 bps, band $0.95–$1.05).

The allowlist is deliberately NOT set here: a new vault starts empty,
and the owner adds their own recipients in the Allowlist section, each
with a note (keterangan) kept in the browser — nothing is added for the
user, and nothing is carried over from another vault (Will, 21 Dec 2026).
The Allowlist section shows the selected vault's real allowlist, read
live with the contract's `get_allowlist` view, and the Pay section pays
the recipient chosen in its "Pay to" picker.

The new vault is saved in the browser (localStorage) as “My vault” and
added to the vault picker, so the balance card, Pay, Try the guard and
Activity follow it like the built-in vaults. Its SAC balance key is
derived at runtime with the SDK — the same construction as the stored
Vault #2/#7 keys (verified in Node: the derivation reproduces Vault
#2's stored key exactly). A fresh vault holds 0 USDC, so its balance
reads 0.00 USDC (a missing SAC entry is read as zero, not
"unavailable") and pays block on balance until it is funded. Funding
is manual — the page never moves anyone's USDC. The same section has a
“Get testnet funds” checklist (links only): friendbot for XLM,
Circle faucet (`faucet.circle.com`, 20 testnet USDC, Stellar testnet)
for USDC, the USDC trustline note (issuer
`GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5`), and
sending USDC to the new vault address to fund it. Every vault an
account creates in a browser is kept (newest is "My vault", older ones
"My vault · CB36…53V4", each with its own live allowlist) — creating a
second vault never hides the first.

Verified: `stellar contract build` clean; both bundles rebuild clean
(no esm.sh); the page serves 200 locally with all sections; the
upload/create/init/guard transactions build and XDR
round-trip in Node (16 checks) and the balance-key derivation matches
Vault #2's stored key; `scripts/test-create-vault.mjs` (90 checks:
bundle load, wiring, wasm hash, no-mainnet/no-secrets, all section
ids, faucet links, 4-step list, no auto-allowlist step, live allowlist
wiring, add-recipient form, remove-recipient flow, demo-vault picker hidden for every account, owner note follows the selected vault,
contract errors translated into plain words, multi-vault list, deposit
form + SAC-transfer flow wired in the signing bundle, login distinguishes unknown account from wrong password, one-tap demo button, demo account starts empty like any new user — demo vaults are never offered in the picker, demo logout + fresh login wipe the demo vaults (registered accounts untouched)) passes, and
`scripts/test-app-allowlist.cjs` (29 checks: per-account empty state,
live allowlist rendering, recipient notes, pay picker, Remove button,
demo chips hidden / owner note per account, two vaults kept side by
side, SAC transfer into a vault renders as "Vault funded") passes. The
first real vault creation is proven live — Will created his own vault
from his phone on 21 Dec 2026 (~20:22 WIB, ledger 6367138). NOT
verified yet: adding a recipient from the phone (the new
add-recipient flow) — the VM's egress proxy denies POST to
`soroban-testnet.stellar.org` in this session, and no Varial Wallet
extension exists there. The first real add (by Will, on his phone) is
the end-to-end proof; until then the draft says so plainly instead of
claiming it.

## Deploy on Vercel (free tier)

1. Open https://vercel.com/new and import the repo
   `willdinata/guard-orbit`.
2. Set **Root Directory** to `website` (the site lives in `website/`, not the
   repo root).
3. Framework Preset: **Other**. No build command, no output directory
   override, no environment variables.
4. Deploy. Vercel serves `website/index.html` as a static site.

The live status panel fetches data in the visitor's browser:
- Vault #2 USDC balance — Soroban RPC `getLedgerEntries` (the token-contract
  balance entry; CORS is open on `soroban-testnet.stellar.org`), per selected
  vault. Owner / merchant balances — Horizon testnet
  (`horizon-testnet.stellar.org`).
- Owner / merchant balances — Horizon testnet (`horizon-testnet.stellar.org`).
- If a fetch fails, the field shows “unavailable” — never a fake number.

## Develop locally

```sh
cd website
python3 -m http.server 8080
# open http://127.0.0.1:8080/
```
