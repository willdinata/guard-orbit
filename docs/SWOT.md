# SWOT — Guard Orbit (for the user)

Written 21 Dec 2026, from the product as proven live on Stellar testnet.
The user here is the wallet owner: someone who lets an AI agent spend
from their vault. Every claim below is tied to something built and
verified in this repo; nothing is assumed.

## Strengths — what protects the user today

1. **Fail-closed price guard.** A pay only goes through when the price
   is fresh and both oracles (Reflector + RedStone) agree within 200
   bps. A missing, stale, or disputed price BLOCKS the pay — it never
   skips the check. This is the exact failure mode Will already proved
   on Exponent (S38: a missing price entry skipping NAV-drift checks).
2. **Hard policy bounds.** Per-transaction cap 5 USDC, daily cap 20
   USDC, recipient allowlist, expiry, instant revoke. Even if the
   agent is compromised or hallucinates an amount, the loss is capped
   per day and the owner can revoke instantly.
3. **Cap raises take 24 hours.** An attacker holding the key cannot
   raise the limits and drain the vault in the same move.
4. **Proven live, not a slide.** Will himself set up Vault #2 in
   Varial Wallet and paid 0.01 / $5 / $3 USDC from the website; every pay,
   block, and recovery is on-chain with real tx hashes.
5. **Transparent.** Balance, spent-today, guard status, and Activity
   are live on the website from Soroban RPC + Horizon — the user sees
   exactly what the agent spent.
6. **No custodian, no API key.** The user holds their own key in
   Varial Wallet; no server holds funds or can move them.

## Weaknesses — where the user is still exposed

1. **The agent holds the owner's full key — MITIGATED by per-agent
   session keys (Phase 4, 21 Dec 2026).** The vault used to bound what
   the agent could do *with the vault*, but the key itself was a full
   Stellar account. Now the owner grants one agent a scoped key
   (`grant_agent`: per-tx cap, daily cap, expiry) and the agent pays
   with its OWN key via `agent_pay` — the agent key can never touch
   the owner's XLM or anything outside this vault, and the owner
   revokes one agent instantly (`revoke_agent`). Proven on Vault #9:
   good agent pay $1 signed by the agent key (Horizon source = agent
   address), forced #15 block, revoke, post-revoke #13 block, owner
   pay, re-grant, MCP agent pay. See `docs/AGENT_KEYS.md`.
   **Residual (honest):** the owner key still exists, and the MCP
   server in *owner mode* still holds it — agents must run in agent
   mode (`AGENT_IDENTITY=agent-demo`), owner mode only for the
   owner's own operations. A leaked agent key also still spends up
   to its daily cap before anyone notices, so grant small caps and
   short expiries.
2. **Testnet only.** No mainnet, no real money flows — the user cannot
   use it for real payments today.
3. **Oracle dependence.** RedStone testnet ticks are slow (measured
   gaps up to ~8.4 h; bound is 12 h). If both feeds go stale past the
   bound, the wallet correctly blocks — but the user cannot pay at all
   until a fresh tick arrives.
4. **Two feeds only — MITIGATED by the absolute band (Phase 3c,
   21 Dec 2026).** The deviation check compares two sources. If both
   are wrong in the same direction, the guard used to pass a bad price.
   Now either normalised price outside the $0.95–$1.05 band blocks with
   `out_of_band` — proven on Vault #8 with a forced tight-band block.
   Remaining gap: a third feed (median-of-3) is still a real follow-up —
   Chainlink USDC/USD is live on testnet (proxy
   `CBUF6IADAWPWIDWRTHJNINKXHG2UTIQ6TU2F2HRAXWAI7OT3KJPKK6O4`, read live
   21 Dec 2026: $0.99983542, ~12.2 h old, 24 h heartbeat) — but note
   honestly that a median does NOT fix two feeds wrong together (median
   of [0.85, 0.85, 1.00] is 0.85); it would buy availability, not this
   correctness. See `docs/PRICE_GUARD.md` (Phase 3c addendum).
5. **Low default caps (5 / 20 USDC).** Right for a demo, too small for
   real agent commerce without a deliberate raise — and a raise takes
   24 h to take effect.
6. **Single owner, no recovery.** Lose the Varial Wallet key and the vault
   is lost with it. No multisig, no social recovery.
7. **Varial Wallet-only, no hosted backend.** The merchant and dashboard
   run locally; the website is a showcase + owner tool, not a consumer
   app a stranger can sign up for.

## Opportunities — what this can become

1. **Agent payments are Stellar's 2026 push.** x402 and MPP payments
   are live on mainnet; a guarded wallet fits the agent-economy story
   the ecosystem is actively funding.
2. **The MCP connector already exists.** Claude Desktop agents can
   call `get_balance` / `get_guard_status` / `get_limits` / `pay`
   against the real vault — the product is one step from being usable
   by real agents.
3. **Mainnet path is direct.** Same contract, real USDC, real
   merchants — the testnet proof transfers without a redesign.
4. **Session / per-agent keys — DONE (Phase 4, 21 Dec 2026).** Was
   the obvious next feature: scoped keys that can only pay from the
   vault and never hold the owner key. Built and proven on Vault #9
   (`docs/AGENT_KEYS.md`). The next step in this direction is a fleet
   view: one owner, many agents, many vaults (see #7).
5. **Cross-chain deposits + yield.** Circle CCTP (deposit from any
   chain) and Blend (put idle USDC to work) turn the wallet from a
   spender into a treasury.
6. **The hackathon itself.** $10,000 in XLM, top 10 — the submission
   is ready (repo + website + on-chain proofs).
7. **Fleet dashboard.** One owner, many agents, many vaults — limits,
   spend, and guard status in one place.

## Threats — what can hurt the user

1. **Competitors building the same thing.** Stellar-Policy-Pay and
   Soneso's agent wallet are in this same hackathon with the same
   policy idea. The edge is the price guard; if they add one, the
   differentiation narrows.
2. **Oracle blind spot — narrowed by the band (Phase 3c).** If Reflector
   and RedStone both report a wrong-but-agreeing price *inside* $0.95–
   $1.05, the guard still passes it — the band only catches joint error
   outside that range. A simultaneous outage or manipulation inside the
   band remains the guard's weakest point; a third feed (Chainlink, live
   on testnet) would add one more independent source.
3. **Smart-contract risk.** The vault is hand-rolled and unaudited. A
   bug in the guard or policy code could lock funds or allow over-cap
   pays. OpenZeppelin's audited `stellar-accounts` exists as an
   alternative signing layer (evaluated, not yet adopted).
4. **Key compromise.** The owner key is the single point of failure;
   a compromised agent host leaks it.
5. **Regulation.** Agent-held funds and crypto payments are treated
   differently per country; some jurisdictions require licences for
   anything that looks custodial.
6. **Testnet ≠ mainnet.** Mainnet oracle cadence, fees, and x402/MPP
   behaviour may differ from what was proven on testnet.
7. **Adoption friction.** There is no hosted app — judges and users
   must run the merchant/dashboard themselves, which costs the
   hackathon and real users.

## Bottom line

The product's honest position: it solves one real, proven failure
(the missing-price skip) with a working, owner-tested vault, the
both-feeds-wrong-together hole now has an absolute band proven on
Vault #8, and the owner-key risk now has per-agent session keys
proven on Vault #9 — an agent no longer needs the owner's full key
to pay. The biggest remaining risks are testnet-only (no real money
flows yet) and the owner key itself still existing (the MCP server in
owner mode still holds it; agents must run in agent mode). The next
feature that matters most for the user is mainnet; a Chainlink third
feed is a real but smaller follow-up (it buys availability, not
joint-error correctness).
