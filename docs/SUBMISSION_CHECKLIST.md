# Submission checklist — Guard Orbit (Stellar Hacks: Full Orbit)

- **Submit: 27 Dec 2026** (Will's plan). **Deadline: 30 Dec 2026, 03:00 WIB** (29 Dec 20:00 UTC).
- **Repo:** https://github.com/willdinata/guard-orbit — public, HEAD `3d5f69a` (25 Dec 2026).
- **Live site:** https://guardorbit.vercel.app — verified HTTP 200, current versions (app.js?v=11, auth.js?v=10, soroban.bundle.js?v=9, style.css?v=9).
- **Draft:** `docs/SUBMISSION_DRAFT.md` — rewritten 25 Dec 2026 for the live website (judges' path first, create-vault proven live, video honestly marked pending).
- **Demo script:** `docs/DEMO_SCRIPT.md` — rewritten 25 Dec 2026, website-first (phone clips + terminal replay).

## Ready — no action needed

- [x] Draft rewritten for the Dec 21–25 product (live site, demo login + one-tap button, create-vault, SAC deposit, live allowlist, reload on every transition).
- [x] Repo public, HEAD `3d5f69a`, working tree clean.
- [x] Live site verified 25 Dec 2026 (HTTP 200, current `?v=` on all files).
- [x] Tests green at HEAD: 125/125 (cargo 48/48, merchant 21/21, dashboard 33/33, agent-connector 23/23) + create-vault smoke 90/90, app allowlist harness 29/29, auth harness 12/12.
- [x] Live proofs on record: Vault #7 good pay / forced #12 block / recovery; Vault #8 band proof; Vault #9 session keys; Will's phone proof 21 Dec (vault CDBU…I6VX, 20 USDC SAC deposit, five pays $1/$3/$5/$5/$5); demo reset proven twice.
- [x] Competitor check 24 Dec 2026: price guard in the pay path still unique (Veil's guard is standalone, "Nothing in Veil reads it yet").
- [x] DoraHacks account ready (Will Dinata, jakselmania2@gmail.com, signed in via Google); Stellar Hacks Telegram group approved; contacts @pewpewcoin / +6285782638309.

## Needs Will — decision or action

- [ ] **Demo video phone clips** — Shot 1 of `docs/DEMO_SCRIPT.md`: screen-record on your phone (demo login → empty state → create vault → deposit 20 USDC → $1 pay) and send the clips. Minju records the terminal replay + merchant parts and assembles with ffmpeg. YouTube link must be published from your own account.
- [ ] **Confidentiality scope** (open since 21 Dec) — video visibility (public vs unlisted) and whether the demo account stays on the site. Repo + site are already public; only the video is still controllable.
- [x] **Opus contract-review fix #1** (checked_mul, lib.rs line 447) — DONE 25 Dec 2026. Fix applied + 2 new unit tests (both fail on old code, pass on new) + Vault #10 deployed and proven (`CDIXV7DX57QOLS2CCILMDPMJRGJSXK3SKTP3ITS6DNTJ5WYFSZVNPZQF`, good pay $5 tx `569a042b…` ledger 6424292, forced #12 block, recovery pay $5 tx `dd2ada03…` ledger 6424295). Website now deploys the 0.6.1 wasm for new vaults. Tests 127/127 (cargo 50/50).
- [x] **Website-review Low findings #2/#3/#4** — DONE 25 Dec 2026. #2 legacy vault fallback lines dropped (app.js; fresh account with only legacy keys starts empty, harness CASE H). #3 gate warning line added (index.html: "jangan pakai password yang sama dengan akun lain"). #4 add/remove check the rendered allowlist before building the tx (soroban.js `lastAllowlist`; new harness `scripts/test-allowlist-precheck.cjs` 8/8: no-op add/remove blocked before Freighter, real ones reach buildTx). Live: app.js?v=12, soroban.bundle.js?v=10.
- [ ] **Final draft review** — Will's word (21 Dec): discuss the final draft before submission, many changes expected. Read `docs/SUBMISSION_DRAFT.md` and say what to change.
- [ ] **Submit step (27 Dec)** — Create Build on DoraHacks → organizer questions (Telegram group Yes, @pewpewcoin, Terms tick) → Submit for Review. Say "go" and Minju runs it, then reports the Build URL + status.

## Open / nice-to-have — not blocking submit

- [ ] Dashboard sidebar visual check (never verified visually; no known problem).
- [ ] Vault #6 parks 100 USDC and CARQ…GGLG parks 20 USDC in unused vaults (testnet only, untidy, no real value).
- [ ] Competitor-framing line for the draft/README: "every agent wallet checks caps; ours also checks the price — and refuses to pay when the price can't be trusted" (offered 21 Dec, unanswered).
- [ ] Vault #2 $1 pay (tx `812bb56c…`, ledger 6363209, 21 Dec 14:55 WIB) not yet in the audit log / draft — record only on Will's say.
- [ ] Cross-browser accounts: DROPPED 25 Dec at Will's word ("Sudah lah ga usah"). Accounts stay per-browser; demo account works in any browser. No backend, no database.
