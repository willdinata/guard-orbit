# Development Batch 1 — Guard Orbit (21 Dec 2026)

One day of development on Guard Orbit (Stellar Full Orbit, DoraHacks),
from a working protocol + bare website to a product Will proved live
from his phone. All times WIB, all commits on `master` of
`github.com/willdinata/guard-orbit`, live at `guardorbit.vercel.app`.

## Headline numbers

- **48 commits** on 21 Dec 2026; HEAD `4aad525`.
- **Tests: 125/125** (cargo 48/48, merchant 21/21, dashboard 33/33,
  agent-connector 23/23) + Try-the-guard smoke 21/21.
- **Website checks: 76/76** (create-vault smoke) + **29/29**
  (app allowlist harness).
- **Live proofs by Will himself, from his phone:** Vault #2 built and
  paid; his own vault created, funded, and paid 5 times; daily-cap
  block; price-guard block and recovery; session-key agent pay.
- **Submission: ON HOLD** at Will's word ("Jangan submit dulu, masih
  banyak yang mesti diperbaiki").

## What was built, in order

### 1. Domain + product name (17:20–17:49 WIB)
- Will rejected "orbit". `arcadian`, `guardianangel`, `platonium`
  all TAKEN (live sites). He chose `lumenpay` (looked free, 404) —
  Vercel rejected adding `lumenpay.vercel.app`: "already assigned to
  another team".
- **Lesson recorded:** a 404 on a `.vercel.app` address does NOT prove
  it is free — a team can own it with no deployment; only Vercel's own
  domain-add attempt proves availability.
- `guardorbit` accepted in one attempt, live 17:39 WIB
  (`aca9b1e`). Product renamed Guard Orbit 17:40–17:47 (website,
  README, submission draft, Vercel project, GitHub repo — 24 files,
  `be983c0`, `fd53623`, `ca22381`, `8ff9c0a`).
- **Decision (Will, 17:49):** code identifiers stay as-is
  (`GuardedWallet`, `guarded-wallet`, `guarded_wallet.wasm`, on-chain
  `version()`, `guarded-owner` identity) — live vaults cannot change.

### 2. Owner dashboard + judges' login (18:22–18:30)
- Dashboard: Overview, Activity with per-payment memo form
  (keterangan — the chain knows who/when/how much, never "for what"),
  Agents, Blocked (5 verified blocked events), Allowlist, Guard.
- Demo login for judges: `test` / `guardorbit` (client-side gate,
  openly not real security). **Will tested it himself 18:29: works**
  (`a2dec4b`).

### 3. Desktop layout (18:30–18:35)
- Responsive CSS: ≥900px the site becomes a 2-column grid, dashboard
  gets a sticky sidebar; below 900px the phone column is unchanged
  (`d36b3c7`). Render verified at 1920px, 18:40.
- Activity times now show seconds, so two pays in the same minute no
  longer look identical (Will: "Iya boleh", `94e58fc`).

### 4. Register / login gate (18:56–19:00)
- First entry shows Daftar/Masuk before anything. Register =
  username + password ONLY, SHA-256 hashed, stored in that browser's
  localStorage only; demo account `test` still works (`5d473bc`).

### 5. Self-serve "Create my vault" (18:08–19:45)
- Connect Varial Wallet → testnet funds checklist → signatures → My
  vault → fund it. Branch `feature/create-my-vault` (`c7808cf`),
  merged cleanly (`cca7ba4`).
- **Per-account empty state (19:21–19:30):** a new account no longer
  sees Vault #2 — it lands on "No vault yet" and must create a vault
  first (`736bb88`).
- **Stale-cache incident (19:32–19:34):** Will's phone kept showing
  the old code. Fix: cache-busting `?v=` on every website change
  (`477c1ed`).
- **Onboarding-only screen (19:36–19:40):** a new account sees ONLY
  the create-vault flow until a vault exists (`cc2b71d`).
- **Merged to live 19:44–19:45** at Will's word ("Coba langsung live
  aja jangan preview", "Cepat!"). Live JS verified byte-for-byte.

### 6. Login-gate-only fix (19:56–20:02)
- The desktop grid rule un-hid `<main>` under the gate on wide
  viewports (Will's phone was in desktop-site mode). Fix:
  `display: none !important` + `style.css?v=4` (`294f2ad`).
  Re-checked in a fresh browser 20:02: gate only, nothing below it.

### 7. Allowlist goes live (20:24–20:52)
- Will's complaint: a new vault auto-inherited the demo merchant.
  Causes: create flow auto-added it (step 5), and the Allowlist
  section was a static block hardcoding the merchant for every vault.
- Fix (`2f13512`, `?v=5`): create flow is now **4 signatures**
  (upload, create, init, guard) — a new vault starts EMPTY; the
  Allowlist reads the selected vault's real `get_allowlist` live,
  with an add-recipient form (address + keterangan); Pay has a
  "Pay to" picker fed by the live allowlist.
- **Remove button** (`939217f`, `?v=6`): every allowlist row has an
  owner-only Remove (`remove_recipient`, simulated first, signed in
  Varial Wallet).

### 8. Demo vaults hidden + plain-words errors (20:54–21:0x)
- Demo chips (Vault #2/#7/#8/#9) hidden for every account except the
  demo account `test`; owner note follows the selected vault
  (`c39f0d3`, `app.js?v=7`).
- Contract errors translated into plain words (`friendlyContractError`,
  codes 1–16); #9 gets a fund hint (`75d69fa`, `soroban?v=7`).
- **Will's correction (21:12):** GCN4…6SLZ (his own Varial Wallet)
  IS his intended merchant — GDUH…WNKX is only the demo merchant.
  Minju's earlier advice to remove GCN4 was wrong, and is retracted.

### 9. Multi-vault fix (21:12–21:20)
- Will created a second vault (CDBU…I6VX, 21:03 WIB) and the site only
  remembered the newest one, so CB36…53V4 vanished from view (nothing
  deleted on-chain).
- Fix (`70ae309`, `?v=8`): per-account vault LIST, newest first;
  every vault an account creates is kept, each with its own
  allowlist. Smoke 64/64, harness 27/27.
- **Known limit:** CB36…53V4 cannot be recovered into Will's browser
  from this fix alone — its address was overwritten before the fix.
  A recover-by-address affordance is still to be built.

### 10. Deposit button (21:24–21:43)
- Will: "Gimana cara depositnya? Tambahkan fungsi dan tombol deposit
  ke vault dulu di bagian atas!"
- First version (`ea5fefc`, `?v=8`): a classic Stellar payment to the
  vault's contract address. **Failed 21:34 on Will's phone:
  "Deposit failed: destination is invalid"** — the JS SDK's
  `Operation.payment` only accepts G… addresses and throws for a C…
  contract address (reproduced in Node, stellar-sdk 17.5.0).
- Fix (`4aad525`, `soroban?v=9`, `app.js?v=9`): deposit is now a **SAC
  transfer** — invoke the USDC contract's `transfer(from, to, amount)`
  with the vault as `to`, the same proven path every vault was funded
  by. Verified by live simulation before building (20 USDC passes;
  99,999 USDC fails `Error(Contract, #10)`, the SAC's
  insufficient-balance code — NOT the vault's #9). Amount → exact
  stroops via BigInt. Activity feed renders a SAC transfer into the
  vault as "Vault funded". Smoke 76/76, harness 29/29.

## Live proof of the whole loop (21:41–21:42 WIB, Will's phone)

On his own vault **CDBU…I6VX** (owner GBMB…OTUD):

| Step | Time (WIB) | Tx (prefix) |
|---|---|---|
| Deposit 20.00 USDC | 21:41:02 | `85122a96…` |
| Pay $1 to GCN4…6SLZ | 21:41:22 | `c0267e2a…` |
| Pay $3 | 21:41:37 | `e41c6540…` |
| Pay $5 | 21:41:57 | `01fa631b…` |
| Pay $5 | 21:42:17 | `b3e02ef4…` |
| Pay $5 | 21:42:32 | `61760474…` |

Verified live from the chain: vault **1.00 USDC** (20 − 19), owner
**6,510.33 USDC**, spent today **19.00/20 USDC** — only $1 of daily
headroom left; the cap resets 07:00 WIB, 22 Dec 2026.

## Also proven earlier in the day

- Vault #2 built by Will himself (init/guard/allowlist signed in
  Varial Wallet), $1/$3/$5 pays, daily-cap test (third $5 blocked #7).
- Vault #7 (Phase 7 guard) + Vault #8 (absolute price band
  $0.95–$1.05, forced `out_of_band` block + recovery).
- Vault #9 session keys: grant, agent pay $1 signed by the agent key,
  $5 blocked #15, revoke + post-revoke blocked #13, owner pay still
  works, MCP agent pay $1.
- Fresh-clone check 16:21 WIB: 125/125, wasm hash matches.
- Competitor check 15:37 WIB: price guard inside the pay path still
  unique (Veil: standalone guard, "Nothing in Veil reads it yet").

## Still open (candidates for Batch 2)

1. ~~Restore CB36…53V4 into Will's picker (recover-by-address).~~
   **SKIPPED 21:52 WIB at Will's word** — judges judge the final
   product, not the development process; CB36…53V4 is an unfinished
   dev artifact, not a deliverable. The final draft will be discussed
   before submission, with many changes expected.
2. Dashboard sidebar visual check (only appears after login).
3. Demo video (5-shot live-pay replay, `docs/DEMO_SCRIPT.md`) —
   offered 16:21 WIB, no answer yet.
4. DoraHacks submission — ON HOLD at Will's word.
5. Competitor-framing line for the draft/README — offered 15:38 WIB,
   unanswered.
