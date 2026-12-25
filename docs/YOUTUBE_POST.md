# YouTube post — Guard Orbit demo video

## Title

Guard Orbit — The Agent Wallet That Refuses to Pay on Bad Prices

## Description

AI agents that spend money need a wallet that can't be tricked into paying on bad data.

Guard Orbit is a Soroban vault on Stellar testnet. Before any payment settles, it checks the USDC price from two live oracles — Reflector and RedStone. Both must agree and be fresh, or the payment is refused. No price, no payment.

In this video: log in with the demo account, create your own vault from the website, fund it with testnet USDC, add a recipient, and pay $1 — every step guarded by per-transaction and daily caps, an allowlist, and the price check.

Try it live: https://guardorbit.vercel.app
Source code: https://github.com/willdinata/guard-orbit
Built for Stellar Hacks: Full Orbit on DoraHacks.
Testnet only — no real funds involved.

## Optional paragraph — include ONLY if the video also shows the forced block + recovery (terminal replay)

The vault is proven on testnet with a forced price-guard block: when the guard is tightened, the pay reverts with Error #12 and no USDC moves — then the guard is restored and the payment goes through.

## Tags

Stellar, Soroban, Stellar testnet, agent wallet, AI agent, USDC, price oracle, Reflector, RedStone, fail-closed, smart contract, Web3 wallet, DoraHacks, hackathon, crypto

## Visibility note (open decision)

Public vs Unlisted is still undecided (21 Dec 2026). An Unlisted link still works for the DoraHacks submission — upload as Unlisted first if unsure.
