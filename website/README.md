# Website — Guarded Agent Wallet

Static wallet-style page for the project: one centered wallet card with the
live vault balance, limits, allowlist, activity, and the price guard.
Plain HTML + CSS + JS, no backend, no secrets, no keys. Four vaults, with a
selector in the Pay section (default: Vault #2, Will's own Freighter vault):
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
stays owner-only via Freighter (Freighter holds the owner key, not the
agent key) — there is no agent-pay button, and the agent section says so.

## Signing bundle — no CDN at runtime

`soroban.js` is the source; `soroban.bundle.js` is what the page loads.
The bundle is built with esbuild and contains `@stellar/stellar-sdk`
(17.5.0) + `@stellar/freighter-api` (6.0.2) — no esm.sh import at runtime.
This was the fix for 21 Dec 2026, when the esm.sh imports failed to load
on Will's phone over slow LTE within the page's 10s watchdog and the
Connect button was dead. The watchdog now says "still loading" at 60s
and only reports failure at 180s.

Rebuild after any edit to `soroban.js`:

```sh
sh website/build-bundle.sh   # from the repo root
```

It installs the pinned packages once into `/tmp/guarded-bundle-build`,
bundles, and fails if the output still references esm.sh. Commit the
rebuilt `soroban.bundle.js` with the source change. Verified: the bundle
imports cleanly in Node with DOM stubs (`__guardedPayReady === true`)
and serves 200 from a local server with all other site files.

## Pay (Freighter, testnet, owner only) — `soroban.js`

The page has a real Pay flow: connect Freighter, pick an amount
($1 / $3 / $5 USDC — 0.01 USDC was too small, changed 21 Dec 2026 at
Will's word), and if the connected address is the selected vault's
owner, pay that amount to the merchant through the vault's guarded
`pay` — built with `@stellar/stellar-sdk`, simulated first, signed in
Freighter (`@stellar/freighter-api` 6.0.2), submitted to Soroban
testnet RPC, with the real tx hash or the real revert/auth error
shown. $5 is the per-tx cap, so every choice fits the policy.

Owner-only is not a UI choice — the contract requires the owner's
signature (`owner.require_auth()`), so a visitor's Freighter address
cannot pay from the selected vault; the page says so plainly instead of
showing a fake pay button. Without Freighter installed, the page says
so too. Verified: the JS tx-construction + simulation path was proven
in Node with the same SDK calls (tx builds, simulate returns no error,
ledger 6355093 for Vault #7). The Freighter extension handshake itself
was NOT testable in this VM (no extension exists there) — try it in a
real browser with Freighter installed.

## Setting up Vault #2 (owner only) — “Set up this vault”

Vault #2 is deployed and funded (100 USDC) but uninitialized: `init`
calls `owner.require_auth()`, so only Will himself can initialize it —
the deployer cannot do it for him (proven by simulation: the same init
simulated from the deployer returns an auth entry for Will's address,
`GCN4…SLZ`). On the website, with Vault #2 selected and connected as
its owner, the “Set up this vault” button runs init + set_guard +
add_recipient — each simulated first, then signed in Freighter (3
signatures) and submitted. Until then Vault #2 cannot pay at all: its
guard is unconfigured, so every pay fails closed with Error #12
(also proven by simulation, source = Will).

## Deploy on Vercel (free tier)

1. Open https://vercel.com/new and import the repo
   `willdinata/guarded-agent-wallet`.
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
