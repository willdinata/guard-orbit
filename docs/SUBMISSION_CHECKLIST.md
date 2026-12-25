# Submission checklist — Guard Orbit (Stellar Hacks: Full Orbit)

- **Submit: 26 Dec siang** — Will reads and understands the draft first (plan moved up from 27 Dec). **Deadline: 30 Dec 2026, 03:00 WIB** (29 Dec 20:00 UTC).
- **Repo:** https://github.com/willdinata/guard-orbit — public, branch master.
- **Live site:** https://guardorbit.vercel.app — verified HTTP 200 on 26 Dec 2026, current versions (app.js?v=13, auth.js?v=12, soroban.bundle.js?v=13, create-vault.bundle.js?v=11, style.css?v=9, dashboard.js?v=4).
- **Draft:** `docs/SUBMISSION_DRAFT.md` — cleaned 26 Dec 2026: pure submission text now, nothing in it is addressed to Will. All process notes for Will live in this checklist.
- **Demo script:** `docs/DEMO_SCRIPT.md` — rewritten 25 Dec 2026, website-first (phone clips + terminal replay).

## Ready — no action needed

- [x] Draft rewritten for the Dec 21–25 product (live site, demo login + one-tap button, create-vault, SAC deposit, live allowlist, reload on every transition).
- [x] Repo public, working tree clean.
- [x] Live site verified 25 Dec 2026 (HTTP 200, current `?v=` on all files).
- [x] Tests green at HEAD: 127/127 (cargo 50/50, merchant 21/21, dashboard 33/33, agent-connector 23/23) + create-vault smoke 91/91, app allowlist harness 30/30, auth harness 12/12, allowlist pre-check 8/8, try-guard 21/21.
- [x] Live proofs on record: Vault #7 good pay / forced #12 block / recovery; Vault #8 band proof; Vault #9 session keys; Will's phone proof 21 Dec (vault CDBU…I6VX, 20 USDC SAC deposit, five pays $1/$3/$5/$5/$5); demo reset proven twice.
- [x] Competitor check 24 Dec 2026: price guard in the pay path still unique (Veil's guard is standalone, "Nothing in Veil reads it yet").
- [x] DoraHacks account ready (Will Dinata, jakselmania2@gmail.com, signed in via Google); Stellar Hacks Telegram group approved; contacts @pewpewcoin / +6285782638309.

## Needs Will — decision or action

- [x] **Demo video** — DONE 26 Dec 2026: recorded and uploaded by Will as Unlisted, https://youtu.be/OlONvrFIufo. Shows the current product on the live website. Post text: `docs/YOUTUBE_POST.md`.
- [ ] **Confidentiality scope** (open since 21 Dec) — video visibility DECIDED 26 Dec 2026 (Unlisted). Remaining: whether the demo account stays on the site. Repo + site are already public.
- [x] **Independent code-review fix #1** (checked_mul, lib.rs line 447) — DONE 25 Dec 2026. Fix applied + 2 new unit tests (both fail on old code, pass on new) + Vault #10 deployed and proven (`CDIXV7DX57QOLS2CCILMDPMJRGJSXK3SKTP3ITS6DNTJ5WYFSZVNPZQF`, good pay $5 tx `569a042b…` ledger 6424292, forced #12 block, recovery pay $5 tx `dd2ada03…` ledger 6424295). Website now deploys the 0.6.1 wasm for new vaults. Tests 127/127 (cargo 50/50).
- [x] **Website-review Low findings #2/#3/#4** — DONE 25 Dec 2026. #2 legacy vault fallback lines dropped (app.js; fresh account with only legacy keys starts empty, harness CASE H). #3 gate warning line added (index.html: "don't reuse a password from another account"). #4 add/remove check the rendered allowlist before building the tx (soroban.js `lastAllowlist`; new harness `scripts/test-allowlist-precheck.cjs` 8/8: no-op add/remove blocked before Varial Wallet, real ones reach buildTx). Live: app.js?v=13, soroban.bundle.js?v=13, create-vault.bundle.js?v=11.
- [ ] **Final draft review** — Will's word (21 Dec): discuss the final draft before submission, many changes expected. Read `docs/SUBMISSION_DRAFT.md` and say what to change.
- [ ] **Submit step (26 Dec)** — Create Build on DoraHacks → organizer questions (Telegram group Yes, @pewpewcoin, Terms tick) → Submit for Review. Say "go" and Minju runs it, then reports the Build URL + status. Don't leave it to the last hour; the demo replay needs daily-cap headroom on Vault #7 (20 USDC/day, resets daily).

## Open / nice-to-have — not blocking submit

- [ ] Dashboard sidebar visual check (never verified visually; no known problem).
- [ ] Vault #6 parks 100 USDC and CARQ…GGLG parks 20 USDC in unused vaults (testnet only, untidy, no real value).
- [ ] Competitor-framing line for the draft/README: "every agent wallet checks caps; ours also checks the price — and refuses to pay when the price can't be trusted" (offered 21 Dec, unanswered).
- [ ] Vault #2 $1 pay (tx `812bb56c…`, ledger 6363209, 21 Dec 14:55 WIB) not yet in the audit log / draft — record only on Will's say.
- [ ] Cross-browser accounts: DROPPED 25 Dec at Will's word ("Sudah lah ga usah"). Accounts stay per-browser; demo account works in any browser. No backend, no database.
