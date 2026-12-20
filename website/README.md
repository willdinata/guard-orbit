# Website — Guarded Agent Wallet

Static wallet-style page for the project: one centered wallet card with the
live Vault #7 balance, limits, allowlist, activity, and the price guard.
Plain HTML + CSS + JS, no build step, no backend, no secrets, no keys, no
signing flow.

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
