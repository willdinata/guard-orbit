# Per-agent session keys (Phase 4)

`guarded-wallet 0.6.0 phase-4-agent-keys`, 21 Dec 2026. Design, threat
model, and how to use them. The contract change is in
`contracts/guarded_wallet/src/lib.rs`; the live proof is Vault #9
(`CDGU6FRRCWBASPUKLOHJZAB4COFJWIPOQTYCAT7QZYHFQSLAKVMJHT3K`).

## The problem

Before Phase 4, `pay()` required the OWNER's signature
(`cfg.owner.require_auth()`). An agent could only pay by holding the
owner's full Stellar key — a key that is full-power outside the vault
too: it can move the owner's XLM, sign anything, and drain any other
vault the same key owns. The vault bounded what the agent could do
*with the vault's funds* (caps, allowlist, guard), but the key itself
was the whole blast radius. That was SWOT weakness #1, and the
competitor AgentVault already had real session keys.

## The design

A contract-level agent registry — NOT Stellar account signers
(signers are too coarse: a signer can sign anything, and removing one
is an account-level operation).

- **Storage:** `agents: Map<Address, AgentKey>` in instance storage,
  plus `aspend: Map<Address, DaySpend>` for per-agent daily spend.
  `AgentKey = { allowed: bool, per_tx_cap: i128, daily_cap: i128,
  expiry: u64 }` (expiry 0 = never). Day boundary is the same UTC day
  as the vault's own spend (`ledger.timestamp() / 86400`).
- **`grant_agent(agent, per_tx_cap, daily_cap, expiry)`** — owner-only.
  Caps must be > 0 and <= the vault's currently-effective caps
  (enforced at grant; a later raise of the vault caps does NOT raise
  an agent's caps — re-grant to raise them). Emits `agent_granted`
  with (agent, per_tx_cap, daily_cap, expiry).
- **`revoke_agent(agent)`** — owner-only, instant. The entry is kept
  with `allowed: false` (not deleted), so `get_agent` still shows it
  and the website can display "revoked". Re-granting the same address
  restores it with new caps. Revoking an address that was never
  granted is a no-op success. Emits `agent_revoked` with the agent.
- **`agent_pay(agent, recipient, amount)`** — the agent's own key
  signs (`agent.require_auth()`), never the owner's. Checks, in order:
  0. price guard (same check 0 as `pay`, including the absolute band);
  1. vault not revoked / not expired; 2. agent registered + allowed
  (else `AgentNotAuthorized` #13) and not expired (else `AgentExpired`
  #14); 3. `agent.require_auth()`; 4. recipient allowlisted;
  5. amount <= agent per-tx cap (`AgentOverPerTxCap` #15) AND <= vault
  per-tx cap (#6); 6. agent spent_today + amount <= agent daily cap
  (`AgentOverDailyCap` #16) AND vault spent_today + amount <= vault
  daily cap (#7); 7. vault balance covers it. Then the transfer, and
  BOTH spend counters advance. Emits `agent_paid` with (agent,
  recipient, amount, agent_spent_today_after) — distinct from `paid`,
  so the audit log and the website can tell an agent pay from an owner
  pay. Blocked agent attempts emit two-topic `blocked` events with the
  reason as the second topic (`agent_not_authorized`, `agent_expired`,
  `agent_per_tx_cap`, `agent_daily_cap`), matching the existing
  `blocked/per_tx_cap` style.
- **Views:** `get_agent(agent) -> Option<AgentKey>` (a revoked key is
  returned with `allowed: false`; never granted returns None),
  `get_agent_spent_today(agent) -> i128`.
- **Errors (new, distinct from the vault's #6/#7 so judges and the
  website can tell them apart):** AgentNotAuthorized = 13,
  AgentExpired = 14, AgentOverPerTxCap = 15, AgentOverDailyCap = 16.
- **`pay()` is UNCHANGED in behavior.** `init` / `set_guard` /
  `set_guard_params` / `set_price_band` signatures are unchanged.
  Old vaults (0.4.0 / 0.5.0) run old wasm and have no agent registry.

## Threat model — what a leaked agent key can and cannot do

A leaked agent key is bad, but bounded — that is the whole point.

**It CAN:**
- Pay from THIS vault only, to allowlisted recipients only, up to
  its per-tx cap per payment and its daily cap per UTC day, until its
  expiry — and only while the guard passes (fresh, agreeing, in-band
  price) and the vault itself is not revoked/expired.
- Nothing else. It cannot change caps, the allowlist, the guard, or
  the expiry; it cannot grant or revoke other agents; it cannot move
  the vault's funds anywhere the allowlist does not permit.

**It CANNOT:**
- Touch the owner's XLM or any other account, vault, or asset — the
  agent key is a separate Stellar account that holds only XLM for
  fees (Friendbot-funded) and never holds USDC.
- Pay above its caps, pay a non-allowlisted recipient, or pay when
  the price guard fails — the vault enforces all of that on-chain,
  not in the agent's code.
- Survive a revoke: `revoke_agent` takes effect on the next
  invocation (instant, no delay). The owner key is never needed to
  contain a leak — revoke first, investigate after.

**Residual risk (honest):** the owner key still exists, and the MCP
server in *owner mode* still holds it (it signs with the owner's
local identity). Session keys remove the need to hand the owner key
to an agent — use agent mode (`AGENT_IDENTITY=agent-demo`) for
agents, owner mode only for the owner's own operations. A leaked
agent key also still spends up to its daily cap before anyone
notices, so grant small caps and short expiries (the demo grant is
1 USDC/tx, 5 USDC/day, 7 days).

## How to grant / revoke / use

Grant (owner signs, e.g. via the proof script or the MCP server in
owner mode):

```
grant_agent(agent_address, per_tx_cap_units, daily_cap_units, expiry_unix)
# demo grant: 10_000_000 (1 USDC), 50_000_000 (5 USDC), now + 7*86400
```

Revoke (owner signs, instant):

```
revoke_agent(agent_address)
```

Use (the agent signs with its own key — MCP agent mode does this):

```
AGENT_IDENTITY=agent-demo GUARDED_VAULT_ID=<vault> python agent_connector/demo_agent_keys.py
# or: agent_connector/server.py with the same env vars, then the pay tool
```

Check a key live: `get_agent(agent)` and
`get_agent_spent_today(agent)` (Soroban RPC simulate, or the MCP
`get_limits` tool in agent mode, which reports both vault and agent
caps).

## Key-handling rules

- Agent secrets live ONLY in `~/.config/stellar/identity/<stem>.toml`
  (same place as `guarded-owner.toml`), mode 0600, never printed,
  never in the repo, logs, or commits. Only the public address is
  ever written down.
- The demo agent (`agent-demo`,
  `GDEK7EG6PW5HJM2CKOE7TDP4B25274CFIUW44HEKF5KQ3BI3ZX6JYZXH`) holds
  testnet XLM for fees only (Friendbot, 10,000 XLM) and no USDC
  trustline — it never holds USDC by design.
- Grant the smallest caps the agent actually needs, with the
  shortest expiry that still works. Re-grant (same call) to raise
  them; revoke the moment an agent is done or suspect.
- The website NEVER holds an agent key: its Pay stays owner-only via
  Varial Wallet (Varial Wallet holds the owner key, not the agent key), and
  the agent section on the page is read-only display.

## Live proof (Vault #9, 21 Dec 2026)

All Horizon-verified, testnet. Full receipts in `docs/PROGRESS.md`
(Phase 4 section) and `data/audit.json` (phase `vault-9-agent-keys`,
8 entries).

- Swap 100 USDC for 45.7043529 XLM (0.457044 XLM/USDC),
  `99c4f4281f53cdb16ab3b4c70788e7fa12bd4c8fde5a6cf023fb9e0b33966109`,
  ledger 6364007.
- Vault #9 `CDGU6FRRCWBASPUKLOHJZAB4COFJWIPOQTYCAT7QZYHFQSLAKVMJHT3K`,
  0.6.0 (wasm sha256 `2ea923f5…277e`), owner guarded-owner, caps 5/20
  USDC, guard (3600, 43200, 200) + band $0.95–$1.05.
  init `e59ded9b374a7e854ee3fb34cb2727898b4126b1465bcbf1c7fd1a336b7e3644`
  (6364011); set_guard `4631d050f2414419f778c92e8cf57ee62acd032ec4d3fe515c3b37baa689521f`
  (6364012); add_recipient `06fec04934636f74dcdedb3a7fafd60a333514d004bf44f3e240f5d3e6e8e342`
  (6364013); fund 100 USDC `593fe33df2c2cb189f59f7b47839ee777ec51c77c0c6485df9cf4f95f0e788d0`
  (6364014).
- **Grant** `7b5c754c65453dd051d9844ecf57952a7eb5614f67843ff4a12a26c30b394d65`
  (6364015): agent per-tx 1 USDC, daily 5 USDC, expiry 7 days.
- **Good agent pay $1**
  `c41a52df22bae842d50d8f54f1d388a8380bc58c5d0a3d204884c3bab7bd1cc2`
  (6364017) — Horizon `source_account` IS the agent address
  `GDEK…YZXH`, successful. Reflector $0.99978986 (133 s old), RedStone
  $0.99979946 (18,223 s old), deviation 0 bps.
- **Forced block:** agent tries $5 → simulation reverts
  `HostError: Error(Contract, #15)` + `blocked`/`agent_per_tx_cap`
  (no tx hash, no USDC moved).
- **Revoke** `ec989c23249a610a26d5a707d942fd83217667b504770ac1ef40892632b19db5`
  (6364018); `get_agent` after shows `allowed: false`.
- **Block after revoke:** agent tries $1 → simulation reverts
  `HostError: Error(Contract, #13)` + `blocked`/`agent_not_authorized`.
- **Owner pay $1**
  `bd2cb31e7a2b077828f4074fec41b9d3327f5fa7e529d8119ecc43b784c23d1a`
  (6364019) — owner path untouched.
- **Re-grant** `c6731541df28e11f31d12289bea7b67448433017a7aa55bec65b08e0e223810b`
  (6364028): same caps, new 7-day expiry; `get_agent` shows
  `allowed: true`.
- **MCP agent pay $1**
  `e519c863f77fa914027c750079d1ef6dd22f526673d696f24c9188dbf3e02ff9`
  (6364053) — through the MCP server only
  (`AGENT_IDENTITY=agent-demo`), Horizon source = agent address.
- Final state: Vault #9 97.00 USDC, spent_today 3.00/20 USDC
  (agent 2.00/5, owner 1.00), merchant 42.14 USDC, owner 2.00 USDC.
  Vault #2 / #7 / #8 untouched.

## Tests

- **Cargo: 48/48** — 33 prior + 15 new agent tests (grant by
  non-owner fails, grant above vault caps fails, unregistered #13,
  expired #14, over agent per-tx #15 even under the vault cap, over
  agent daily #16, revoked #13, re-grant works, guard + allowlist +
  vault caps still enforced on agent pays, owner pay unchanged,
  agent spend resets next day, and two auth-tree tests proving
  `grant_agent` requires the OWNER's auth and `agent_pay` requires
  the AGENT's auth — via `env.auths()`, since `mock_all_auths`
  alone would pass either).
- **Agent connector: 23/23** — 14 prior + 9 new agent-mode
  `validate_pay` tests.
- The non-owner grant failure is also proven live by simulation in
  the unit test (a stranger's mocked auth cannot satisfy
  `owner.require_auth()`).
