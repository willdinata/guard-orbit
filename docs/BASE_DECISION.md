# Smart-account base decision

Decided 17 Dec 2026, from repo-by-repo research (licence, last-updated, code read first — Will's standing rule).

## Chosen: OpenZeppelin `stellar-accounts` v0.8.0 (pinned `=0.8.0`)

- Repo: https://github.com/OpenZeppelin/stellar-contracts (`packages/accounts`, crate `stellar-accounts`)
- Licence: **MIT** — repo metadata, README and `LICENSE` all agree.
- Last updated: last commit **14 Dec 2026** ("Bump soroban-sdk to 30.0.0 (#1021)"), HEAD `a3725b8`, v0.8.0.
- Audited: smart-accounts framework audited Oct 2025 (v0.5.0), Jan 2026 (v0.6.0), Apr 2026 (v0.7.0), Oct 2026 (v0.8.0 release audit), all by OpenZeppelin. README still warns it is experimental software, as-is.
- What it gives us: context rules (Default / CallContract / CreateContract, max 15 signers and 5 policies per rule), delegated signers via external verifier contracts (ed25519, secp256r1/secp256k1, BLS, RSA, passkeys), and policies — spending limit, multisig threshold, session, recovery, admin access, **recipient allowlist (added 4 Dec 2026, #1008)**. The official docs have an "Agent Wallet (testnet)" walkthrough that is exactly our use case: owner rule + agent rule (`CallContract(token)`, capped per period, expiring), with a Node signing script.
- Gotchas: v0.8.0 changed the auth digest; the TS `smart-account-kit` client does **not** yet support v0.7.3/v0.8.0 (support in review, PR #17) — client signing must be hand-rolled from the docs script, budget a day. Threshold policies silently diverge if signers change; removing the last admin rule can brick the account — always keep an owner/recovery rule.

## Backup: Crossmint `stellar-smart-account`

- Repo: https://github.com/Crossmint/stellar-smart-account
- Licence: **Apache 2.0 — with a flag.** `LICENSE` text is verbatim Apache 2.0 and README says Apache 2.0, but GitHub repo metadata reports "Other (NOASSERTION)" (licence not machine-detected).
- Last updated: last commit **14 Dec 2026** (audit-finding remediations). Latest release established: factory `v1-alpha2` (28 Apr 2026); v3 (ML-DSA signers) merged to `main`, unreleased, audit in progress.
- Provides a complete deployable account system (multisig, passkeys, token-transfer policy with cumulative limits + reset windows + recipient allowlists, factory, upgradeable). Near-zero contract code for the base.
- **Known live defect, 20 Nov 2026:** the V1→V2 migration drops the time-window policy and writes the signer with expiration 0 — an expired agent key revives as an unrestricted signer (proven repro, wallet drained). We would deploy fresh so migration would not bite us directly, but it signals upgrade-path risk. Pin to a reviewed commit, never `main`, if we ever use it.

## Fallback only: hand-rolled vault

No licence to verify. Several hundred lines of unaudited Rust (`__check_auth`, auth digest/nonce, signer/policy storage, windowed limits) — highest risk, buys nothing OZ does not give us. Only if both libraries block us.

## What this means for this repo

- **Day 1–2 bare vault** (`contracts/guarded_wallet`) is a hand-rolled minimal vault on purpose: it proves the toolchain, testnet deploy, funding and payment end-to-end with the smallest possible surface, and it is the policy/guard core.
- **Days 19–21:** the vault's policy is re-expressed on top of OZ `stellar-accounts` v0.8.0 (pinned): the OZ account becomes the agent's signing identity (owner rule + capped agent rule with spending-limit + recipient-guard policies), and the fail-closed price guard becomes a custom policy / guard contract call. The hand-rolled vault remains as the treasury contract the OZ account controls, or is replaced by the OZ account directly if that proves cleaner — decision recorded here when made.
- The price guard itself (Reflector + RedStone SEP-40) is custom code either way; neither library provides it.

## Phase 2 decision (17 Dec 2026, ~02:30 WIB) — OZ attempt made, hand-rolled vault extended

**Genuine attempt, then decision on evidence.** `stellar-accounts =0.8.0` was
fetched from crates.io and its source read (crate extracted to `/tmp`, since
removed):

- Licence confirmed **MIT** in the published crate metadata.
- **SDK mismatch:** the crate pins `soroban-sdk = "28.0.0"`; this repo is on
  SDK 30 / Stellar CLI 30.1.0. Adopting OZ would force a workspace downgrade
  to SDK 28 and re-verification of the whole toolchain.
- **Wrong shape for this phase:** it is a full smart-account framework (its
  own `__check_auth`, context rules, signer registry), not an embeddable
  vault-policy library. The 0.8.0 crate ships only three policies
  (`simple_threshold`, `weighted_threshold`, `spending_limit`) — **no
  recipient-allowlist policy** (grep for recipient/allowlist: nothing) and
  **no cap-raise-delay policy**. Expiry exists only as a rule `valid_until`
  ledger sequence. So OZ would not have provided either Phase 2 policy;
  both would still be custom code, plus a hand-rolled client signer
  (the TS `smart-account-kit` still does not support v0.8.0).
- **Decision:** extend the hand-rolled vault for Phase 2 (expiry +
  24h cap-raise delay, ~150 lines, 13/13 unit tests, proven on testnet as
  vault #4). OZ stays the documented base for the signing-identity layer
  (owner rule + capped agent rule) when the demo needs a real smart
  account — that is a separate, larger step, not a Phase 2 shortcut.

## Verified testnet addresses (17 Dec 2026)

| Item | Address |
|---|---|
| Testnet USDC (SAC) | `CBIELTK6YBZJU5UP2WWQEUCYKLPU6AUNZ2BQ4WWFEIE3USCIHMXQDAMA` (7 decimals) |
| Testnet USDC issuer | `GBBD47IF6LWK7P7MDEVSCWR7DPUWV3NY3DTQEVFL4NAT4AQH3ZLLFLA5` |
| Reflector testnet — DEX feed | `CAVLP5DH2GJPZMVO7IJY4CVOD5MWEFTJFVPD2YY2FQXOQHRGHK4D6HLP` |
| Reflector testnet — External CEX/DEX feed | `CCYOZJCOPG34LLQQ7N24YXBM7LL62R7ONMZ3G6WZAAYPB5OYKOMJRN63` |
| Reflector testnet — Fiat/FX feed | `CCSSOHTBL3LEWUCBBEB5NJFC2OKFRC74OWEIJIZLRJBGAAU4VMU5NV4W` |
| RedStone testnet multi-feed adapter | `CBIHT4HVRIT5OMVLSXZ44J2ZAXYBDDGOSCN3LTN2DOC6SWHDS5IP6BK3` (BTC, ETH, XLM, USDC, PYUSD, SolvBTC) |
| RedStone testnet BTC/USD | `CA4ANRUJLWRNEY6JT46LP2O7YM2R7HJWYWWIQUPW3WQEYXTV7GHIPC3L` |
| RedStone testnet ETH/USD | `CBCT7A5D5SBYUNXYD223N7ODZGENYJPEK32XNVWM3DJ4YFIWQGZUHWIM` |

Note: there is **no single RedStone testnet SEP-40 contract**; mainnet SEP-40 is `CBMGLKUQZVSAIL5CPDDAWSUY7MAKXISHMOZEVLMBUWBMFGHRJSR4WYRF`. On testnet use the multi-feed adapter / per-asset feeds, or Reflector for SEP-40.

## Phase 3 probe notes (17 Dec 2026, ~02:40 WIB — see `docs/PRICE_GUARD.md`)

- Reflector External prices USDC as `Other("USDC")`, 14 decimals, 5-min ticks; `lastprice(Stellar(USDC))` returns `None` on it.
- RedStone adapter is **not SEP-40**: read path is `read_price_data_for_feed("USDC")`, price U256 8 decimals, timestamps in **milliseconds**. USDC tick was ~81 min old at probe — hence the guard's default `max_staleness` of 7200 s (not 3600 s).
- Reflector Fiat feed has **no USDC** (fiat only); Reflector DEX feed's 9 Stellar assets include **neither USDC nor XLM**; RedStone per-asset feeds are BTC/ETH only. The guard's two live sources are Reflector External + RedStone adapter.
- Guard implemented **inside the vault contract**, not as a separate `contracts/price_guard/` contract (one deploy, one auth/storage/events surface; the guard's only external calls are vault → oracle reads either way).
