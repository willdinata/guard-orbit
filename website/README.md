# Website — Guarded Agent Wallet

Static wallet-style page for the project: one centered wallet card with the
live Vault #7 balance, limits, allowlist, activity, and the price guard.
Plain HTML + CSS + JS, no build step, no backend, no secrets, no keys.

## Pay (Freighter, testnet, owner only) — `soroban.js`

The page has a real Pay flow: connect Freighter, and if the connected
address is the vault owner, pay 0.01 USDC to the merchant through the
vault's guarded `pay` — built with `@stellar/stellar-sdk` (ESM via
esm.sh, pinned 17.5.0), simulated first, signed in Freighter
(`@stellar/freighter-api` 6.0.2, ESM via esm.sh), submitted to Soroban
testnet RPC, with the real tx hash or the real revert/auth error shown.

Owner-only is not a UI choice — the contract requires the owner's
signature (`owner.require_auth()`), so a visitor's Freighter address
cannot pay from this vault; the page says so plainly instead of showing
a fake pay button. Without Freighter installed, the page says so too.
Verified: the JS tx-construction + simulation path was proven in Node
with the same SDK calls (tx builds, simulate returns no error, ledger
6355093). The Freighter extension handshake itself was NOT testable in
this VM (no extension exists there) — try it in a real browser with
Freighter installed.

## Deploy on Vercel (free tier)

1. Open https://vercel.com/new and import the repo
   `willdinata/guarded-agent-wallet`.
2. Set **Root Directory** to `website` (the site lives in `website/`, not the
   repo root).
3. Framework Preset: **Other**. No build command, no output directory
   override, no environment variables.
4. Deploy. Vercel serves `website/index.html` as a static site.

The live status panel fetches data in the visitor's browser:
- Vault #7 USDC balance — Soroban RPC `getLedgerEntries` (the token-contract
  balance entry; CORS is open on `soroban-testnet.stellar.org`).
- Owner / merchant balances — Horizon testnet (`horizon-testnet.stellar.org`).
- If a fetch fails, the field shows “unavailable” — never a fake number.

## Develop locally

```sh
cd website
python3 -m http.server 8080
# open http://127.0.0.1:8080/
```
