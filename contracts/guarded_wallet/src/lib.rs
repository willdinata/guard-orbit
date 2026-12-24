//! Guarded Agent Wallet — vault with Phase 2 policy enforcement and the
//! Phase 3 fail-closed price guard.
//!
//! A Soroban vault holding testnet USDC. The owner funds it with a plain
//! asset transfer; `pay` moves USDC from the vault to an allowlisted
//! recipient, but only if the payment is within the per-transaction cap
//! and the daily cap, the vault has not been revoked, and the vault has
//! not expired — and only if the on-chain price guard passes (check 0).
//!
//! Phase 2 policy (this version):
//! * Expiry — the vault has an expiry timestamp; `pay` after expiry
//!   reverts with `Error::Expired` and emits a `blocked:expired` event.
//! * Limit-change delay — the owner can LOWER a cap immediately, but
//!   RAISING a cap only takes effect after `CAP_CHANGE_DELAY` (24h).
//!   `set_caps` records the raise as pending (`pending value` +
//!   `effective_at`); `pay` uses the currently-effective cap, never the
//!   pending one. See `docs/BASE_DECISION.md` for why this is hand-rolled
//!   rather than OpenZeppelin `stellar-accounts` v0.8.0.
//!
//! Phase 3 price guard (this version) — see `docs/PRICE_GUARD.md` for the
//! full design and the live oracle probe results. In short: `pay` first
//! reads the USDC price from TWO independent live sources — Reflector's
//! External CEX/DEX feed (SEP-40, `lastprice(Other("USDC"))`, 14 decimals)
//! and RedStone's multi-feed adapter (`read_price_data_for_feed("USDC")`,
//! U256, 8 decimals, millisecond timestamps) — and blocks the payment
//! (revert + `blocked:price` event) if either feed is unconfigured,
//! missing, unreadable, stale, non-positive, or the two disagree beyond
//! `max_deviation_bps`. A missing price entry BLOCKS; it never skips the
//! check — that skip is the Exponent S38 failure mode this guard exists
//! to prevent.
//!
//! Phase 3c absolute price band (this version): the deviation check is
//! relative, so two feeds that are wrong TOGETHER pass it with deviation
//! 0. The band adds an absolute check — either normalised price outside
//! $0.95–$1.05 blocks with reason `out_of_band` (owner-tunable via
//! `set_price_band`; (0, 0) disables it). The guard lives inside this contract (not a separate
//! `price_guard` contract): one deploy, one auth/storage/events surface,
//! and the guard's only external calls are vault -> oracle reads either
//! way (see `docs/PRICE_GUARD.md` for the justification).
//!
//! Phase 4 per-agent session keys (this version) — see
//! `docs/AGENT_KEYS.md` for the full design. `pay` requires the OWNER's
//! signature, so an agent must hold the owner's full key to pay — a key
//! that is full-power outside the vault too. `agent_pay` lets the owner
//! grant a scoped key to ONE agent: the agent signs with its OWN key,
//! and the vault enforces the agent's own per-tx cap, daily cap and
//! expiry on top of the vault's caps, allowlist and price guard. The
//! owner revokes a single agent key instantly (`revoke_agent`) without
//! touching the owner key or any other agent's key. A leaked agent key
//! can only do what that agent was granted — never more.

#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, token, Address, Env, IntoVal, Map,
    String, Symbol, U256, Vec,
};

#[contracttype]
#[derive(Clone)]
pub struct Config {
    pub owner: Address,
    /// SEP-41 token the vault pays in (testnet USDC).
    pub token: Address,
    /// Max USDC (in the token's smallest units) per single payment.
    pub per_tx_cap: i128,
    /// Max USDC per UTC day.
    pub daily_cap: i128,
    pub revoked: bool,
    /// Unix timestamp after which `pay` is blocked. 0 = never expires.
    pub expiry: u64,
}

/// A cap raise waiting out the delay. Each cap is `Some` only when a
/// raise for that cap is pending; a lowering applies at once and never
/// lands here.
#[contracttype]
#[derive(Clone)]
pub struct PendingCaps {
    pub per_tx_cap: Option<i128>,
    pub daily_cap: Option<i128>,
    /// Unix timestamp at which the pending raise(s) take effect.
    pub effective_at: u64,
}

/// Seconds a cap raise waits before taking effect (24h).
pub const CAP_CHANGE_DELAY: u64 = 86400;

// --- Phase 3: fail-closed price guard (see docs/PRICE_GUARD.md) ---

/// SEP-40 price data as returned by Reflector's `lastprice`.
#[contracttype]
#[derive(Clone)]
pub struct Sep40PriceData {
    pub price: i128,
    pub timestamp: u64,
}

/// SEP-40 asset argument. Reflector's External feed lists USDC as
/// `Other("USDC")` — NOT as `Stellar(USDC contract)` (that returns None).
#[contracttype]
#[derive(Clone)]
pub enum Sep40Asset {
    Stellar(Address),
    Other(Symbol),
}

/// RedStone adapter price data as returned by
/// `read_price_data_for_feed`. Timestamps are MILLISECONDS and the price
/// is a U256 — both differ from Reflector and are normalised in
/// `check_price_guard`.
#[contracttype]
#[derive(Clone)]
pub struct RedStonePriceData {
    pub package_timestamp: u64,
    pub price: U256,
    pub write_timestamp: u64,
}

/// The guard's live configuration. Both feeds price the vault's token
/// (USDC) in USD; feed A is a SEP-40 feed (Reflector External), feed B
/// is a RedStone-style adapter.
///
/// Staleness is PER FEED, not one bound for both (Phase 7, 17 Dec 2026):
/// the two feeds have very different push cadences on testnet — Reflector
/// ticks every 5 min, while RedStone USDC ticks are hours apart: the
/// cadence measurement (`data/redstone-cadence-2026-12-17.log`) observed
/// gaps of 30,200 s (~8.4 h) and 12,470 s (~3.5 h), so a single bound is
/// either far too loose for Reflector or false-blocks on a healthy
/// RedStone tick. Each feed is judged against its own bound; a
/// missing/stale/non-positive/divergent price still BLOCKS — the bound is
/// looser, the check is never skipped (the Exponent S38 mode).
///
/// Absolute price band (Phase 3c, 21 Dec 2026): the deviation check is
/// RELATIVE — it only sees the two feeds disagreeing. If BOTH feeds
/// report the same wrong price (e.g. both $0.85 while the true price is
/// $1.00), deviation is 0 and the guard would pass it (SWOT weakness
/// #4). The band is an ABSOLUTE check against the known truth that the
/// vault's token is a dollar stablecoin: either normalised feed price
/// outside [`min_price`, `max_price`] blocks with reason `out_of_band`.
/// Defaults $0.95–$1.05 — 5x wider than the observed stablecoin wobble,
/// far tighter than any real depeg the guard must catch.
#[contracttype]
#[derive(Clone)]
pub struct GuardConfig {
    pub feed_a: Address,
    pub feed_b: Address,
    /// Max age of a Reflector (feed A) tick, in seconds.
    pub max_staleness_a: u64,
    /// Max age of a RedStone (feed B) tick, in seconds.
    pub max_staleness_b: u64,
    /// Max disagreement between the two feeds, in basis points.
    pub max_deviation_bps: u32,
    /// Absolute price band, 8-decimal fixed point (same scale as the
    /// normalised feed prices). A normalised feed price outside
    /// [`min_price`, `max_price`] blocks the pay (`out_of_band`).
    /// (0, 0) disables the band.
    pub min_price: i128,
    /// Upper end of the absolute price band (8 decimals). See `min_price`.
    pub max_price: i128,
}

/// Default max staleness for Reflector (1 h = 12 missed 5-min ticks).
/// A dead Reflector feed is still caught within the hour.
pub const DEFAULT_MAX_STALENESS_A: u64 = 3600;
/// Default max staleness for RedStone (12 h = 43200 s). FINAL, measured
/// (21 Dec 2026): the cadence sampler (`data/redstone-cadence-2026-12-17.log`)
/// observed two tick transitions, gaps 30,200 s (~8.4 h) and 12,470 s
/// (~3.5 h) — irregular, so the bound sits ~43% above the longest observed
/// gap (43,200 / 30,200 = 1.43). A feed that has genuinely stopped updating
/// is still caught within 12 h. Reflector's 5-min ticks are judged by their
/// own tight bound, so the loose RedStone bound never weakens them.
/// The earlier 14,400 s (4 h) value was PROVISIONAL (~2x the minimum
/// observed interval) and would false-block on a healthy 8.4 h gap.
/// See `docs/PRICE_GUARD.md` (Phase 7 addendum).
pub const DEFAULT_MAX_STALENESS_B: u64 = 43200;
/// Default max deviation between the two feeds (200 bps = 2%).
pub const DEFAULT_MAX_DEVIATION_BPS: u32 = 200;
/// Default absolute price band (8-decimal fixed point): $0.95–$1.05.
/// USDC is a dollar stablecoin; the live feeds agreed to ~2 bps at every
/// probe, so $0.95–$1.05 is 25x wider than normal wobble and still
/// catches any real depeg or a pair of feeds that are wrong together.
/// See `GuardConfig::min_price` / `max_price`.
pub const DEFAULT_MIN_PRICE: i128 = 95_000_000;
/// Upper end of the default absolute price band ($1.05, 8 decimals).
pub const DEFAULT_MAX_PRICE: i128 = 105_000_000;
/// Reflector quotes 14 decimals; the guard normalises to 8 (RedStone's
/// scale) by dividing by 10^6.
const REFLECTOR_TO_8_DECIMALS: i128 = 1_000_000;

#[contracttype]
#[derive(Clone)]
pub struct DaySpend {
    /// UTC day number (timestamp / 86400) the spend below belongs to.
    pub day: u64,
    pub spent: i128,
}

// --- Phase 4: per-agent session keys (see docs/AGENT_KEYS.md) ---

/// A scoped key granted to ONE agent. The agent signs `agent_pay` with
/// its own key; the vault enforces these caps (in the token's smallest
/// units) on top of the vault's own caps, allowlist and price guard.
/// `allowed: false` means revoked — the entry is kept (so `get_agent`
/// still shows it) instead of deleted, and re-granting the same address
/// restores it with new caps.
#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct AgentKey {
    pub allowed: bool,
    pub per_tx_cap: i128,
    pub daily_cap: i128,
    /// Unix timestamp after which the agent key stops working.
    /// 0 = never expires.
    pub expiry: u64,
}

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum Error {
    AlreadyInitialized = 1,
    NotInitialized = 2,
    NotOwner = 3,
    Revoked = 4,
    RecipientNotAllowed = 5,
    OverPerTxCap = 6,
    OverDailyCap = 7,
    BadAmount = 8,
    InsufficientBalance = 9,
    /// Vault expiry timestamp has passed.
    Expired = 10,
    BadCap = 11,
    /// Fail-closed price guard blocked the payment (missing / stale /
    /// divergent price, or the guard is not configured). The reason is in
    /// the `blocked:price` event.
    PriceGuardBlocked = 12,
    /// `agent_pay` from an address that was never granted a key, or
    /// whose key was revoked (`revoke_agent`).
    AgentNotAuthorized = 13,
    /// The agent key's expiry timestamp has passed.
    AgentExpired = 14,
    /// The payment exceeds the AGENT's own per-transaction cap
    /// (distinct from #6, the vault's per-tx cap).
    AgentOverPerTxCap = 15,
    /// The payment would exceed the AGENT's own daily cap (distinct
    /// from #7, the vault's daily cap).
    AgentOverDailyCap = 16,
}

const CONFIG: Symbol = Symbol::short("config");
const ALLOW: Symbol = Symbol::short("allow");
const SPEND: Symbol = Symbol::short("spend");
const PEND: Symbol = Symbol::short("pend");
const GUARD: Symbol = Symbol::short("guard");
/// Agent registry: Map<Address, AgentKey> (Phase 4 session keys).
const AGENTS: Symbol = Symbol::short("agents");
/// Per-agent daily spend: Map<Address, DaySpend> (Phase 4 session keys).
const ASPEND: Symbol = Symbol::short("aspend");

fn config(env: &Env) -> Config {
    env.storage()
        .instance()
        .get(&CONFIG)
        .unwrap_or_else(|| panic!("not initialized"))
}

fn day_spend(env: &Env) -> DaySpend {
    env.storage().instance().get(&SPEND).unwrap_or(DaySpend {
        day: env.ledger().timestamp() / 86400,
        spent: 0,
    })
}

/// The whole agent registry (empty map when nothing was ever granted).
fn agents(env: &Env) -> Map<Address, AgentKey> {
    env.storage().instance().get(&AGENTS).unwrap_or(Map::new(env))
}

/// The whole per-agent daily-spend map (empty when no agent ever paid).
fn agent_spends(env: &Env) -> Map<Address, DaySpend> {
    env.storage()
        .instance()
        .get(&ASPEND)
        .unwrap_or(Map::new(env))
}

/// An agent's stored day-spend record (a fresh DaySpend for today when
/// the agent never paid). Callers reset it when `spend.day != today`,
/// mirroring `day_spend` / `pay`.
fn agent_spend(env: &Env, agent: &Address) -> DaySpend {
    agent_spends(env).get(agent.clone()).unwrap_or(DaySpend {
        day: env.ledger().timestamp() / 86400,
        spent: 0,
    })
}

fn set_agent_spend(env: &Env, agent: &Address, spend: &DaySpend) {
    let mut map = agent_spends(env);
    map.set(agent.clone(), spend.clone());
    env.storage().instance().set(&ASPEND, &map);
}

fn pending_caps(env: &Env) -> Option<PendingCaps> {
    env.storage().instance().get(&PEND)
}

/// Config with any due pending raise applied (read-only view of the
/// effective caps). Does NOT write storage — `pay` promotes instead.
fn effective_config(env: &Env, cfg: &Config) -> Config {
    let mut out = cfg.clone();
    if let Some(p) = pending_caps(env) {
        if env.ledger().timestamp() >= p.effective_at {
            if let Some(v) = p.per_tx_cap {
                out.per_tx_cap = v;
            }
            if let Some(v) = p.daily_cap {
                out.daily_cap = v;
            }
        }
    }
    out
}

/// Promote a due pending raise into storage. Returns the effective config.
fn promote_pending(env: &Env, cfg: &Config) -> Config {
    let eff = effective_config(env, cfg);
    if eff.per_tx_cap != cfg.per_tx_cap || eff.daily_cap != cfg.daily_cap {
        env.storage().instance().set(&CONFIG, &eff);
        env.storage().instance().remove(&PEND);
    }
    eff
}

// --- Phase 3 price guard internals ---

fn guard_config(env: &Env) -> Option<GuardConfig> {
    env.storage().instance().get(&GUARD)
}

fn emit_blocked_price(env: &Env, reason: &str) {
    env.events().publish(
        (
            Symbol::new(env, "blocked"),
            Symbol::new(env, "price"),
        ),
        Symbol::new(env, reason),
    );
}

/// Check 0 of `pay`: the fail-closed price guard. Reads the USDC price
/// from both configured feeds and blocks unless both are fresh, positive,
/// and agree within `max_deviation_bps`. Any failure mode — unconfigured
/// guard, missing price, unreadable feed, stale tick, non-positive price,
/// divergent prices — emits `blocked:price` with the reason and returns
/// `Err(PriceGuardBlocked)`. A missing price NEVER skips the check.
fn check_price_guard(env: &Env) -> Result<(), Error> {
    let guard = match guard_config(env) {
        Some(g) => g,
        None => {
            emit_blocked_price(env, "unconfigured");
            return Err(Error::PriceGuardBlocked);
        }
    };
    let now = env.ledger().timestamp();

    // Feed A — Reflector SEP-40: lastprice(Other("USDC")) -> Option<PriceData>.
    // try_invoke_contract so a trap / contract error becomes a block, not
    // a host-error abort of the whole payment.
    let asset = Sep40Asset::Other(Symbol::new(env, "USDC"));
    let args_a = Vec::from_array(env, [asset.into_val(env)]);
    let res_a: Result<
        Result<Option<Sep40PriceData>, soroban_sdk::ConversionError>,
        Result<soroban_sdk::Error, soroban_sdk::InvokeError>,
    > = env.try_invoke_contract(
        &guard.feed_a,
        &Symbol::new(env, "lastprice"),
        args_a,
    );
    let price_a = match res_a {
        Ok(Ok(Some(pd))) => pd,
        Ok(Ok(None)) => {
            emit_blocked_price(env, "missing");
            return Err(Error::PriceGuardBlocked);
        }
        _ => {
            emit_blocked_price(env, "call_failed");
            return Err(Error::PriceGuardBlocked);
        }
    };

    // Feed B — RedStone adapter: read_price_data_for_feed("USDC") -> PriceData.
    let feed_id = String::from_str(env, "USDC");
    let args_b = Vec::from_array(env, [feed_id.into_val(env)]);
    let res_b: Result<
        Result<RedStonePriceData, soroban_sdk::ConversionError>,
        Result<soroban_sdk::Error, soroban_sdk::InvokeError>,
    > = env.try_invoke_contract(
        &guard.feed_b,
        &Symbol::new(env, "read_price_data_for_feed"),
        args_b,
    );
    let price_b = match res_b {
        Ok(Ok(pd)) => pd,
        _ => {
            emit_blocked_price(env, "call_failed");
            return Err(Error::PriceGuardBlocked);
        }
    };

    // Normalise both prices to 8 decimals. Reflector: 14 -> 8 (divide by
    // 10^6). RedStone: already 8 decimals, U256 -> u128 (reject overflow).
    let a8: i128 = price_a.price / REFLECTOR_TO_8_DECIMALS;
    let b_raw: u128 = match price_b.price.to_u128() {
        Some(v) => v,
        None => {
            emit_blocked_price(env, "call_failed");
            return Err(Error::PriceGuardBlocked);
        }
    };
    if b_raw > i128::MAX as u128 {
        emit_blocked_price(env, "call_failed");
        return Err(Error::PriceGuardBlocked);
    }
    let b8: i128 = b_raw as i128;
    if a8 <= 0 || b8 <= 0 {
        emit_blocked_price(env, "nonpositive");
        return Err(Error::PriceGuardBlocked);
    }

    // Staleness, per feed. Reflector timestamps are seconds; RedStone's
    // are milliseconds. A future timestamp counts as fresh. Each feed is
    // judged against ITS OWN bound — a slow RedStone tick does not get
    // Reflector's tight bound, and a dead Reflector feed does not get
    // RedStone's loose one. Either feed stale still blocks (fail-closed).
    let ts_b_secs = price_b.package_timestamp / 1000;
    if now.saturating_sub(price_a.timestamp) > guard.max_staleness_a
        || now.saturating_sub(ts_b_secs) > guard.max_staleness_b
    {
        emit_blocked_price(env, "stale");
        return Err(Error::PriceGuardBlocked);
    }

    // Deviation against the mean price, in integer math. Every
    // multiplication here is checked: on an absurd oracle price the
    // products can overflow i128, and an overflow must block the
    // payment (fail-closed) instead of panicking the contract
    // (Opus review #1, Dec 2026). `diff` itself cannot overflow:
    // both prices were just proven positive, so |a8 - b8| <= max(a8, b8).
    let diff = if a8 >= b8 { a8 - b8 } else { b8 - a8 };
    let mean = match a8.checked_add(b8) {
        Some(sum) => sum / 2,
        None => {
            emit_blocked_price(env, "deviation");
            return Err(Error::PriceGuardBlocked);
        }
    };
    let scaled_diff = match diff.checked_mul(10_000) {
        Some(v) => v,
        None => {
            emit_blocked_price(env, "deviation");
            return Err(Error::PriceGuardBlocked);
        }
    };
    let allowed = match (guard.max_deviation_bps as i128).checked_mul(mean) {
        Some(v) => v,
        None => {
            emit_blocked_price(env, "deviation");
            return Err(Error::PriceGuardBlocked);
        }
    };
    if scaled_diff > allowed {
        emit_blocked_price(env, "deviation");
        return Err(Error::PriceGuardBlocked);
    }

    // Absolute price band (Phase 3c): the deviation check above is
    // relative — two feeds that are wrong TOGETHER pass it with deviation
    // 0. USDC is a dollar stablecoin, so either normalised price outside
    // [min_price, max_price] blocks. The band is disabled when both ends
    // are 0 (set_price_band(0, 0)). Bounds are inclusive: exactly
    // $0.95 or exactly $1.05 passes.
    if guard.min_price > 0 && guard.max_price > 0 {
        if a8 < guard.min_price
            || a8 > guard.max_price
            || b8 < guard.min_price
            || b8 > guard.max_price
        {
            emit_blocked_price(env, "out_of_band");
            return Err(Error::PriceGuardBlocked);
        }
    }
    Ok(())
}

#[contract]
pub struct GuardedWallet;

#[contractimpl]
impl GuardedWallet {
    /// Initialise the vault. One-time; panics if called twice.
    /// `expiry` is a unix timestamp after which `pay` is blocked;
    /// pass 0 for no expiry.
    pub fn init(
        env: Env,
        owner: Address,
        token: Address,
        per_tx_cap: i128,
        daily_cap: i128,
        expiry: u64,
    ) {
        if env.storage().instance().has(&CONFIG) {
            panic!("already initialized");
        }
        if per_tx_cap <= 0 || daily_cap <= 0 {
            panic!("caps must be positive");
        }
        owner.require_auth();
        env.storage().instance().set(
            &CONFIG,
            &Config {
                owner,
                token,
                per_tx_cap,
                daily_cap,
                revoked: false,
                expiry,
            },
        );
        env.storage().instance().set(&ALLOW, &Vec::<Address>::new(&env));
        env.storage().instance().set(
            &SPEND,
            &DaySpend {
                day: env.ledger().timestamp() / 86400,
                spent: 0,
            },
        );
    }

    /// Owner-only: add a recipient to the allowlist.
    pub fn add_recipient(env: Env, recipient: Address) -> Result<(), Error> {
        let cfg = config(&env);
        cfg.owner.require_auth();
        if cfg.revoked {
            return Err(Error::Revoked);
        }
        let mut allow: Vec<Address> = env.storage().instance().get(&ALLOW).unwrap();
        if !allow.contains(&recipient) {
            allow.push_back(recipient);
            env.storage().instance().set(&ALLOW, &allow);
        }
        Ok(())
    }

    /// Owner-only: remove a recipient from the allowlist.
    pub fn remove_recipient(env: Env, recipient: Address) -> Result<(), Error> {
        let cfg = config(&env);
        cfg.owner.require_auth();
        let allow: Vec<Address> = env.storage().instance().get(&ALLOW).unwrap();
        let mut next = Vec::new(&env);
        for a in allow.iter() {
            if a != recipient {
                next.push_back(a);
            }
        }
        env.storage().instance().set(&ALLOW, &next);
        Ok(())
    }

    /// Owner-only: revoke the vault instantly. All payments stop.
    pub fn revoke(env: Env) -> Result<(), Error> {
        let mut cfg = config(&env);
        cfg.owner.require_auth();
        cfg.revoked = true;
        env.storage().instance().set(&CONFIG, &cfg);
        env.events().publish(
            (Symbol::new(&env, "revoked"),),
            cfg.owner.clone(),
        );
        Ok(())
    }

    /// Owner-only: set the vault expiry timestamp (0 = never expires).
    /// Takes effect immediately — shortening and lengthening alike, so a
    /// compromised agent can be cut off at once. `pay` after expiry
    /// reverts with `Error::Expired`.
    pub fn set_expiry(env: Env, expiry: u64) -> Result<(), Error> {
        let mut cfg = config(&env);
        cfg.owner.require_auth();
        if cfg.revoked {
            return Err(Error::Revoked);
        }
        cfg.expiry = expiry;
        env.storage().instance().set(&CONFIG, &cfg);
        env.events().publish(
            (Symbol::new(&env, "expiry_set"),),
            expiry,
        );
        Ok(())
    }

    /// Owner-only: change the caps.
    /// * Lowering a cap applies immediately.
    /// * Raising a cap only takes effect after `CAP_CHANGE_DELAY` (24h):
    ///   the raise is recorded as pending and `pay` keeps using the old
    ///   cap until `effective_at`. A later lower cancels a pending raise
    ///   for that cap; a later raise replaces the pending value and
    ///   restarts the delay from now.
    pub fn set_caps(env: Env, per_tx_cap: i128, daily_cap: i128) -> Result<(), Error> {
        let mut cfg = config(&env);
        cfg.owner.require_auth();
        if cfg.revoked {
            return Err(Error::Revoked);
        }
        if per_tx_cap <= 0 || daily_cap <= 0 {
            return Err(Error::BadCap);
        }
        // Settle any raise that is already due before comparing.
        cfg = promote_pending(&env, &cfg);
        let now = env.ledger().timestamp();
        let mut pending = pending_caps(&env).unwrap_or(PendingCaps {
            per_tx_cap: None,
            daily_cap: None,
            effective_at: now + CAP_CHANGE_DELAY,
        });
        let mut changed = false;
        // Per-tx cap.
        if per_tx_cap < cfg.per_tx_cap {
            cfg.per_tx_cap = per_tx_cap;
            pending.per_tx_cap = None;
            changed = true;
        } else if per_tx_cap > cfg.per_tx_cap {
            pending.per_tx_cap = Some(per_tx_cap);
            pending.effective_at = now + CAP_CHANGE_DELAY;
            changed = true;
        } else {
            pending.per_tx_cap = None;
        }
        // Daily cap.
        if daily_cap < cfg.daily_cap {
            cfg.daily_cap = daily_cap;
            pending.daily_cap = None;
            changed = true;
        } else if daily_cap > cfg.daily_cap {
            pending.daily_cap = Some(daily_cap);
            pending.effective_at = now + CAP_CHANGE_DELAY;
            changed = true;
        } else {
            pending.daily_cap = None;
        }
        env.storage().instance().set(&CONFIG, &cfg);
        if pending.per_tx_cap.is_some() || pending.daily_cap.is_some() {
            env.storage().instance().set(&PEND, &pending);
        } else {
            env.storage().instance().remove(&PEND);
        }
        if changed {
            env.events().publish(
                (Symbol::new(&env, "caps_set"),),
                (cfg.per_tx_cap, cfg.daily_cap),
            );
        }
        Ok(())
    }

    /// Owner-only: install (or replace) the price-guard feeds.
    /// `feed_a` is a SEP-40 feed (Reflector External) queried with
    /// `lastprice(Other("USDC"))`; `feed_b` is a RedStone-style adapter
    /// queried with `read_price_data_for_feed("USDC")`. Installs the
    /// default parameters (per-feed `max_staleness_a` 3600 s,
    /// `max_staleness_b` 43200 s, `max_deviation_bps` 200, absolute price
    /// band $0.95–$1.05);
    /// tune them with `set_guard_params` / `set_price_band`. Until the guard is configured,
    /// `pay` is blocked (fail-closed). A payment made while the guard is
    /// unconfigured can never happen — there is no "guard off" state that
    /// pays.
    pub fn set_guard(env: Env, feed_a: Address, feed_b: Address) -> Result<(), Error> {
        let cfg = config(&env);
        cfg.owner.require_auth();
        if cfg.revoked {
            return Err(Error::Revoked);
        }
        env.storage().instance().set(
            &GUARD,
            &GuardConfig {
                feed_a: feed_a.clone(),
                feed_b: feed_b.clone(),
                max_staleness_a: DEFAULT_MAX_STALENESS_A,
                max_staleness_b: DEFAULT_MAX_STALENESS_B,
                max_deviation_bps: DEFAULT_MAX_DEVIATION_BPS,
                min_price: DEFAULT_MIN_PRICE,
                max_price: DEFAULT_MAX_PRICE,
            },
        );
        env.events().publish(
            (Symbol::new(&env, "guard_set"),),
            (feed_a, feed_b),
        );
        Ok(())
    }

    /// Owner-only: tune the guard parameters. `max_deviation_bps` above
    /// 10000 (100%) is rejected. Setting `max_deviation_bps` to 0 blocks
    /// any payment where the two feeds differ at all; setting a
    /// `max_staleness_*` to 0 blocks any tick older than the current
    /// second on that feed. The two staleness bounds are independent:
    /// tighten Reflector's without touching RedStone's, and vice versa.
    pub fn set_guard_params(
        env: Env,
        max_staleness_a: u64,
        max_staleness_b: u64,
        max_deviation_bps: u32,
    ) -> Result<(), Error> {
        let cfg = config(&env);
        cfg.owner.require_auth();
        if cfg.revoked {
            return Err(Error::Revoked);
        }
        if max_deviation_bps > 10_000 {
            return Err(Error::BadCap);
        }
        let mut guard = match guard_config(&env) {
            Some(g) => g,
            None => {
                return Err(Error::PriceGuardBlocked);
            }
        };
        guard.max_staleness_a = max_staleness_a;
        guard.max_staleness_b = max_staleness_b;
        guard.max_deviation_bps = max_deviation_bps;
        env.storage().instance().set(&GUARD, &guard);
        env.events().publish(
            (Symbol::new(&env, "guard_params"),),
            (max_staleness_a, max_staleness_b, max_deviation_bps),
        );
        Ok(())
    }

    /// Owner-only: set the absolute price band (8-decimal fixed point,
    /// same scale as the normalised feed prices). Either normalised feed
    /// price outside [`min_price`, `max_price`] blocks the pay with
    /// reason `out_of_band` (error #12). Pass (0, 0) to DISABLE the band
    /// — the deviation check still applies. Any other pair must satisfy
    /// `0 < min_price < max_price`, else `BadCap`. The band is what
    /// catches two feeds that are wrong TOGETHER (deviation 0, price
    /// still wrong); it only makes sense for a stablecoin whose true
    /// price is known to sit near $1.
    pub fn set_price_band(
        env: Env,
        min_price: i128,
        max_price: i128,
    ) -> Result<(), Error> {
        let cfg = config(&env);
        cfg.owner.require_auth();
        if cfg.revoked {
            return Err(Error::Revoked);
        }
        if !((min_price == 0 && max_price == 0)
            || (min_price > 0 && max_price > min_price))
        {
            return Err(Error::BadCap);
        }
        let mut guard = match guard_config(&env) {
            Some(g) => g,
            None => {
                return Err(Error::PriceGuardBlocked);
            }
        };
        guard.min_price = min_price;
        guard.max_price = max_price;
        env.storage().instance().set(&GUARD, &guard);
        env.events().publish(
            (Symbol::new(&env, "price_band"),),
            (min_price, max_price),
        );
        Ok(())
    }

    /// The guard configuration (feeds + parameters). Panics if the guard
    /// has not been configured yet.
    pub fn get_guard(env: Env) -> GuardConfig {
        guard_config(&env).unwrap_or_else(|| panic!("guard not configured"))
    }

    /// Pay `amount` of the vault's token to an allowlisted recipient.
    ///
    /// Checks, in order (fail-closed: any failure reverts, no payment):
    /// 0. price guard — both oracle feeds fresh, positive, and agreeing
    ///    within `max_deviation_bps`, AND either normalised price inside
    ///    the absolute band [`min_price`, `max_price`] (emits
    ///    `blocked:price` with the reason, reverts with
    ///    `PriceGuardBlocked`); a missing price blocks, it never skips
    ///    the check.
    /// 1. vault initialised and not revoked (emits `blocked:revoked`)
    /// 2. vault not expired (emits `blocked:expired`)
    /// 3. caller is the owner (the agent acts with the owner's key)
    /// 4. recipient is allowlisted
    /// 5. amount > 0 and <= per-tx cap (currently-effective cap, never a
    ///    pending raise)
    /// 6. today's spend + amount <= daily cap
    /// 7. vault balance covers the payment
    pub fn pay(env: Env, recipient: Address, amount: i128) -> Result<(), Error> {
        // Check 0 — fail-closed price guard, before any policy check.
        check_price_guard(&env)?;
        let cfg = config(&env);
        if cfg.revoked {
            env.events().publish(
                (Symbol::new(&env, "blocked"), Symbol::new(&env, "revoked")),
                recipient.clone(),
            );
            return Err(Error::Revoked);
        }
        if cfg.expiry != 0 && env.ledger().timestamp() >= cfg.expiry {
            env.events().publish(
                (Symbol::new(&env, "blocked"), Symbol::new(&env, "expired")),
                recipient.clone(),
            );
            return Err(Error::Expired);
        }
        // Promote any cap raise whose delay has elapsed, then use the
        // effective caps for every check below.
        let cfg = promote_pending(&env, &cfg);
        cfg.owner.require_auth();
        if amount <= 0 {
            return Err(Error::BadAmount);
        }
        let allow: Vec<Address> = env.storage().instance().get(&ALLOW).unwrap();
        if !allow.contains(&recipient) {
            env.events().publish(
                (Symbol::new(&env, "blocked"), Symbol::new(&env, "recipient")),
                recipient.clone(),
            );
            return Err(Error::RecipientNotAllowed);
        }
        if amount > cfg.per_tx_cap {
            env.events().publish(
                (Symbol::new(&env, "blocked"), Symbol::new(&env, "per_tx_cap")),
                amount,
            );
            return Err(Error::OverPerTxCap);
        }
        let today = env.ledger().timestamp() / 86400;
        let mut spend = day_spend(&env);
        if spend.day != today {
            spend = DaySpend { day: today, spent: 0 };
        }
        if spend.spent + amount > cfg.daily_cap {
            env.events().publish(
                (Symbol::new(&env, "blocked"), Symbol::new(&env, "daily_cap")),
                amount,
            );
            return Err(Error::OverDailyCap);
        }
        let client = token::Client::new(&env, &cfg.token);
        let vault = env.current_contract_address();
        if client.balance(&vault) < amount {
            return Err(Error::InsufficientBalance);
        }
        client.transfer(&vault, &recipient, &amount);
        spend.spent += amount;
        env.storage().instance().set(&SPEND, &spend);
        env.events().publish(
            (Symbol::new(&env, "paid"),),
            (recipient, amount, spend.spent),
        );
        Ok(())
    }

    /// Owner-only: grant (or re-grant) a per-agent session key.
    ///
    /// The agent's caps must be > 0 and <= the vault's CURRENTLY
    /// effective caps — a raise of the vault caps later does NOT raise
    /// an agent's caps; re-grant to raise them. `expiry` is a unix
    /// timestamp after which the key stops working; 0 = never expires.
    /// A revoked agent can be re-granted: this overwrites the stored
    /// key with `allowed: true` and the new caps. Emits `agent_granted`
    /// with (agent, per_tx_cap, daily_cap, expiry).
    pub fn grant_agent(
        env: Env,
        agent: Address,
        per_tx_cap: i128,
        daily_cap: i128,
        expiry: u64,
    ) -> Result<(), Error> {
        let cfg = config(&env);
        cfg.owner.require_auth();
        if cfg.revoked {
            return Err(Error::Revoked);
        }
        // Compare against the effective caps, settling any due raise
        // first (same promotion `pay` does).
        let cfg = promote_pending(&env, &cfg);
        if per_tx_cap <= 0
            || daily_cap <= 0
            || per_tx_cap > cfg.per_tx_cap
            || daily_cap > cfg.daily_cap
        {
            return Err(Error::BadCap);
        }
        let mut map = agents(&env);
        map.set(
            agent.clone(),
            AgentKey {
                allowed: true,
                per_tx_cap,
                daily_cap,
                expiry,
            },
        );
        env.storage().instance().set(&AGENTS, &map);
        env.events().publish(
            (Symbol::new(&env, "agent_granted"),),
            (agent, per_tx_cap, daily_cap, expiry),
        );
        Ok(())
    }

    /// Owner-only: revoke an agent's session key, instantly. The entry
    /// is kept with `allowed: false` (so `get_agent` still shows it and
    /// the website can display "revoked") instead of being deleted.
    /// Revoking an address that was never granted is a no-op success.
    /// Emits `agent_revoked` with the agent address.
    pub fn revoke_agent(env: Env, agent: Address) -> Result<(), Error> {
        let cfg = config(&env);
        cfg.owner.require_auth();
        if cfg.revoked {
            return Err(Error::Revoked);
        }
        let mut map = agents(&env);
        if let Some(mut key) = map.get(agent.clone()) {
            key.allowed = false;
            map.set(agent.clone(), key);
            env.storage().instance().set(&AGENTS, &map);
            env.events().publish(
                (Symbol::new(&env, "agent_revoked"),),
                agent,
            );
        }
        Ok(())
    }

    /// Pay `amount` of the vault's token to an allowlisted recipient,
    /// signed by a GRANTED agent's own key — never the owner's.
    ///
    /// Checks, in order (fail-closed: any failure reverts, no payment):
    /// 0. price guard — same check 0 as `pay`, including the absolute
    ///    band (emits `blocked:price`, reverts `PriceGuardBlocked`)
    /// 1. vault initialised and not revoked (emits `blocked:revoked`)
    /// 2. vault not expired (emits `blocked:expired`)
    /// 3. agent registered + allowed (emits `blocked:agent_not_authorized`,
    ///    reverts `AgentNotAuthorized` #13) and not expired (emits
    ///    `blocked:agent_expired`, reverts `AgentExpired` #14)
    /// 4. caller is the agent (the agent's key signs this invocation)
    /// 5. recipient is allowlisted
    /// 6. amount > 0, <= agent per-tx cap (emits
    ///    `blocked:agent_per_tx_cap`, reverts `AgentOverPerTxCap` #15)
    ///    AND <= vault per-tx cap (#6)
    /// 7. today's agent spend + amount <= agent daily cap (emits
    ///    `blocked:agent_daily_cap`, reverts `AgentOverDailyCap` #16)
    ///    AND today's vault spend + amount <= vault daily cap (#7)
    /// 8. vault balance covers the payment
    ///
    /// On success both spend counters advance and the event is
    /// `agent_paid` with (agent, recipient, amount,
    /// agent_spent_today_after) — distinct from `paid`, so the audit
    /// log and the website can tell an agent pay from an owner pay.
    pub fn agent_pay(
        env: Env,
        agent: Address,
        recipient: Address,
        amount: i128,
    ) -> Result<(), Error> {
        // Check 0 — fail-closed price guard, before any policy check.
        check_price_guard(&env)?;
        let cfg = config(&env);
        if cfg.revoked {
            env.events().publish(
                (Symbol::new(&env, "blocked"), Symbol::new(&env, "revoked")),
                agent.clone(),
            );
            return Err(Error::Revoked);
        }
        if cfg.expiry != 0 && env.ledger().timestamp() >= cfg.expiry {
            env.events().publish(
                (Symbol::new(&env, "blocked"), Symbol::new(&env, "expired")),
                agent.clone(),
            );
            return Err(Error::Expired);
        }
        let key = match agents(&env).get(agent.clone()) {
            Some(k) if k.allowed => k,
            _ => {
                env.events().publish(
                    (
                        Symbol::new(&env, "blocked"),
                        Symbol::new(&env, "agent_not_authorized"),
                    ),
                    agent.clone(),
                );
                return Err(Error::AgentNotAuthorized);
            }
        };
        if key.expiry != 0 && env.ledger().timestamp() >= key.expiry {
            env.events().publish(
                (
                    Symbol::new(&env, "blocked"),
                    Symbol::new(&env, "agent_expired"),
                ),
                agent.clone(),
            );
            return Err(Error::AgentExpired);
        }
        // Promote any cap raise whose delay has elapsed, then use the
        // effective caps for every check below.
        let cfg = promote_pending(&env, &cfg);
        // The AGENT's key signs — never the owner's.
        agent.require_auth();
        if amount <= 0 {
            return Err(Error::BadAmount);
        }
        let allow: Vec<Address> = env.storage().instance().get(&ALLOW).unwrap();
        if !allow.contains(&recipient) {
            env.events().publish(
                (
                    Symbol::new(&env, "blocked"),
                    Symbol::new(&env, "recipient"),
                ),
                recipient.clone(),
            );
            return Err(Error::RecipientNotAllowed);
        }
        if amount > key.per_tx_cap {
            env.events().publish(
                (
                    Symbol::new(&env, "blocked"),
                    Symbol::new(&env, "agent_per_tx_cap"),
                ),
                amount,
            );
            return Err(Error::AgentOverPerTxCap);
        }
        if amount > cfg.per_tx_cap {
            env.events().publish(
                (
                    Symbol::new(&env, "blocked"),
                    Symbol::new(&env, "per_tx_cap"),
                ),
                amount,
            );
            return Err(Error::OverPerTxCap);
        }
        let today = env.ledger().timestamp() / 86400;
        let mut aspent = agent_spend(&env, &agent);
        if aspent.day != today {
            aspent = DaySpend { day: today, spent: 0 };
        }
        if aspent.spent + amount > key.daily_cap {
            env.events().publish(
                (
                    Symbol::new(&env, "blocked"),
                    Symbol::new(&env, "agent_daily_cap"),
                ),
                amount,
            );
            return Err(Error::AgentOverDailyCap);
        }
        let mut spend = day_spend(&env);
        if spend.day != today {
            spend = DaySpend { day: today, spent: 0 };
        }
        if spend.spent + amount > cfg.daily_cap {
            env.events().publish(
                (
                    Symbol::new(&env, "blocked"),
                    Symbol::new(&env, "daily_cap"),
                ),
                amount,
            );
            return Err(Error::OverDailyCap);
        }
        let client = token::Client::new(&env, &cfg.token);
        let vault = env.current_contract_address();
        if client.balance(&vault) < amount {
            return Err(Error::InsufficientBalance);
        }
        client.transfer(&vault, &recipient, &amount);
        spend.spent += amount;
        env.storage().instance().set(&SPEND, &spend);
        aspent.spent += amount;
        set_agent_spend(&env, &agent, &aspent);
        env.events().publish(
            (Symbol::new(&env, "agent_paid"),),
            (agent, recipient, amount, aspent.spent),
        );
        Ok(())
    }

    // --- read-only views (for the dashboard / judges) ---

    /// The agent's session key, or None when the address was never
    /// granted one. A revoked key is returned with `allowed: false`.
    pub fn get_agent(env: Env, agent: Address) -> Option<AgentKey> {
        agents(&env).get(agent)
    }

    /// How much the agent has spent today (0 when the agent never paid,
    /// or its last payment was on an earlier UTC day).
    pub fn get_agent_spent_today(env: Env, agent: Address) -> i128 {
        let today = env.ledger().timestamp() / 86400;
        let spend = agent_spend(&env, &agent);
        if spend.day == today {
            spend.spent
        } else {
            0
        }
    }

    // --- read-only views (for the dashboard / judges) ---

    pub fn get_config(env: Env) -> Config {
        // Show the caps actually in force right now, including a raise
        // whose delay has elapsed (promotion itself happens on `pay`).
        let cfg = config(&env);
        effective_config(&env, &cfg)
    }

    /// The pending cap raise, if any: (per-tx cap, daily cap, effective_at).
    /// A `None` entry means no raise is pending for that cap.
    pub fn get_pending_caps(env: Env) -> PendingCaps {
        pending_caps(&env).unwrap_or(PendingCaps {
            per_tx_cap: None,
            daily_cap: None,
            effective_at: 0,
        })
    }

    pub fn get_allowlist(env: Env) -> Vec<Address> {
        env.storage().instance().get(&ALLOW).unwrap()
    }

    pub fn get_spent_today(env: Env) -> i128 {
        let today = env.ledger().timestamp() / 86400;
        let spend = day_spend(&env);
        if spend.day == today {
            spend.spent
        } else {
            0
        }
    }

    pub fn get_balance(env: Env) -> i128 {
        let cfg = config(&env);
        token::Client::new(&env, &cfg.token).balance(&env.current_contract_address())
    }

    pub fn version(env: Env) -> String {
        String::from_str(&env, "guarded-wallet 0.6.1 checked-deviation")
    }
}

#[cfg(test)]
mod test;
