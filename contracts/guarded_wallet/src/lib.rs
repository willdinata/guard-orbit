//! Guarded Agent Wallet — vault with Phase 2 policy enforcement.
//!
//! A Soroban vault holding testnet USDC. The owner funds it with a plain
//! asset transfer; `pay` moves USDC from the vault to an allowlisted
//! recipient, but only if the payment is within the per-transaction cap
//! and the daily cap, the vault has not been revoked, and the vault has
//! not expired.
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
//! The fail-closed price guard (Reflector + RedStone, SEP-40) is NOT in
//! this contract yet — it lands 22–24 Dec as `contracts/price_guard` and
//! is wired into `pay` then as check 0 (before any policy check). Until
//! then, `pay` enforces policy only.

#![no_std]

use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, token, Address, Env, String, Symbol,
    Vec,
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

#[contracttype]
#[derive(Clone)]
pub struct DaySpend {
    /// UTC day number (timestamp / 86400) the spend below belongs to.
    pub day: u64,
    pub spent: i128,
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
}

const CONFIG: Symbol = Symbol::short("config");
const ALLOW: Symbol = Symbol::short("allow");
const SPEND: Symbol = Symbol::short("spend");
const PEND: Symbol = Symbol::short("pend");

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

    /// Pay `amount` of the vault's token to an allowlisted recipient.
    ///
    /// Checks, in order (fail-closed: any failure reverts, no payment):
    /// 0. (Phase 3 seam) price guard — NOT wired yet; when it lands it
    ///    runs here, before any of the below settles: stale / missing /
    ///    divergent price blocks the payment.
    /// 1. vault initialised and not revoked (emits `blocked:revoked`)
    /// 2. vault not expired (emits `blocked:expired`)
    /// 3. caller is the owner (the agent acts with the owner's key)
    /// 4. recipient is allowlisted
    /// 5. amount > 0 and <= per-tx cap (currently-effective cap, never a
    ///    pending raise)
    /// 6. today's spend + amount <= daily cap
    /// 7. vault balance covers the payment
    pub fn pay(env: Env, recipient: Address, amount: i128) -> Result<(), Error> {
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
        String::from_str(&env, "guarded-wallet 0.2.0 phase-2-policy")
    }
}

#[cfg(test)]
mod test;
