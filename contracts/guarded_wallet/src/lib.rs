//! Guarded Agent Wallet — bare vault (Day 1–2).
//!
//! A Soroban vault holding testnet USDC. The owner funds it with a plain
//! asset transfer; `pay` moves USDC from the vault to an allowlisted
//! recipient, but only if the payment is within the per-transaction cap
//! and the daily cap, and the vault has not been revoked.
//!
//! The fail-closed price guard (Reflector + RedStone, SEP-40) is NOT in
//! this contract yet — it lands 22–24 Dec as `contracts/price_guard` and
//! is wired into `pay` then. Until then, `pay` enforces policy only.
//! Deliberately minimal: no passkeys, no smart-account framework yet —
//! the base-framework decision (hand-rolled vs OpenZeppelin vs
//! Crossmint) is documented in docs/BASE_DECISION.md.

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
}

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
}

const CONFIG: Symbol = Symbol::short("config");
const ALLOW: Symbol = Symbol::short("allow");
const SPEND: Symbol = Symbol::short("spend");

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

#[contract]
pub struct GuardedWallet;

#[contractimpl]
impl GuardedWallet {
    /// Initialise the vault. One-time; panics if called twice.
    pub fn init(env: Env, owner: Address, token: Address, per_tx_cap: i128, daily_cap: i128) {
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

    /// Pay `amount` of the vault's token to an allowlisted recipient.
    ///
    /// Checks, in order (fail-closed: any failure reverts, no payment):
    /// 1. vault initialised and not revoked
    /// 2. caller is the owner (the agent acts with the owner's key)
    /// 3. recipient is allowlisted
    /// 4. amount > 0 and <= per-tx cap
    /// 5. today's spend + amount <= daily cap
    /// 6. vault balance covers the payment
    ///
    /// The price guard is wired in here on 22–24 Dec (check 0, before
    /// any of the above settles): stale / missing / divergent price
    /// blocks the payment.
    pub fn pay(env: Env, recipient: Address, amount: i128) -> Result<(), Error> {
        let cfg = config(&env);
        if cfg.revoked {
            return Err(Error::Revoked);
        }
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
        config(&env)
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
        String::from_str(&env, "guarded-wallet 0.1.0 bare-vault")
    }
}

#[cfg(test)]
mod test;
