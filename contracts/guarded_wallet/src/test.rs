//! Tests for the bare vault. Run with `cargo test`.
//! All amounts are in the token's smallest units (testnet USDC: 7 decimals,
//! so 0.01 USDC = 100_000).

use soroban_sdk::{
    contract, contractimpl, contracttype, symbol_short,
    testutils::{Address as _, AuthorizedFunction, Ledger, MockAuth, MockAuthInvoke},
    token, Address, Env, IntoVal, String, Symbol, U256,
};

use crate::{
    AgentKey, Error, GuardedWallet, GuardedWalletClient, RedStonePriceData, Sep40Asset,
    Sep40PriceData,
};

// --- Phase 3 mock oracles (implement the two live interfaces) ---

/// Mock Reflector SEP-40 feed. Prices are ledger-time-relative: the
/// returned timestamp is `ledger_timestamp - age_secs`, so the mock stays
/// fresh across tests that move the ledger clock. Defaults (no `set` call):
/// price 99_986_418_585_297 (= $0.99986 at 14 decimals), age 0, present.
#[contract]
pub struct MockReflector;

#[contracttype]
#[derive(Clone)]
pub struct MockReflectorState {
    pub price: i128,
    pub age_secs: u64,
    pub present: bool,
}

#[contractimpl]
impl MockReflector {
    pub fn set(env: Env, price: i128, age_secs: u64, present: bool) {
        env.storage().instance().set(
            &Symbol::short("state"),
            &MockReflectorState {
                price,
                age_secs,
                present,
            },
        );
    }

    pub fn lastprice(env: Env, _asset: Sep40Asset) -> Option<Sep40PriceData> {
        let st: MockReflectorState =
            env.storage()
                .instance()
                .get(&Symbol::short("state"))
                .unwrap_or(MockReflectorState {
                    price: 99_986_418_585_297,
                    age_secs: 0,
                    present: true,
                });
        if !st.present {
            return None;
        }
        Some(Sep40PriceData {
            price: st.price,
            timestamp: env.ledger().timestamp().saturating_sub(st.age_secs),
        })
    }
}

/// Mock RedStone adapter. Defaults: price 99_984_383 (= $0.99984 at
/// 8 decimals), age 0.
#[contract]
pub struct MockRedStone;

#[contracttype]
#[derive(Clone)]
pub struct MockRedStoneState {
    pub price: u128,
    pub age_secs: u64,
}

#[contractimpl]
impl MockRedStone {
    pub fn set(env: Env, price: u128, age_secs: u64) {
        env.storage().instance().set(
            &Symbol::short("state"),
            &MockRedStoneState { price, age_secs },
        );
    }

    pub fn read_price_data_for_feed(env: Env, _feed_id: String) -> RedStonePriceData {
        let st: MockRedStoneState =
            env.storage()
                .instance()
                .get(&Symbol::short("state"))
                .unwrap_or(MockRedStoneState {
                    price: 99_984_383,
                    age_secs: 0,
                });
        let ts_ms = env
            .ledger()
            .timestamp()
            .saturating_sub(st.age_secs)
            .saturating_mul(1000);
        RedStonePriceData {
            package_timestamp: ts_ms,
            price: U256::from_u128(&env, st.price),
            write_timestamp: ts_ms,
        }
    }
}

fn setup(env: &Env) -> (GuardedWalletClient, Address, Address, Address, Address) {
    let owner = Address::generate(env);
    let merchant = Address::generate(env);
    let token_admin = Address::generate(env);
    let token_id = env.register_stellar_asset_contract_v2(token_admin).address();
    let contract_id = env.register(GuardedWallet, ());
    let client = GuardedWalletClient::new(env, &contract_id);
    // per-tx cap 0.05 USDC (500_000), daily cap 0.10 USDC (1_000_000)
    client.init(&owner, &token_id, &500_000, &1_000_000, &0); // expiry 0 = never
    // Phase 3: the guard is fail-closed — a vault with no guard configured
    // cannot pay at all, so every test vault gets fresh mock oracles.
    let reflector = env.register(MockReflector, ());
    let redstone = env.register(MockRedStone, ());
    client.set_guard(&reflector, &redstone);
    (client, owner, merchant, contract_id, token_id)
}

/// A vault with NO guard configured (fail-closed: pay must block).
fn setup_unguarded(env: &Env) -> (GuardedWalletClient, Address, Address, Address) {
    let owner = Address::generate(env);
    let merchant = Address::generate(env);
    let token_admin = Address::generate(env);
    let token_id = env.register_stellar_asset_contract_v2(token_admin).address();
    let contract_id = env.register(GuardedWallet, ());
    let client = GuardedWalletClient::new(env, &contract_id);
    client.init(&owner, &token_id, &500_000, &1_000_000, &0);
    (client, merchant, contract_id, token_id)
}

fn mock_reflector<'a>(env: &'a Env, client: &'a GuardedWalletClient<'a>) -> MockReflectorClient<'a> {
    MockReflectorClient::new(env, &client.get_guard().feed_a)
}

fn mock_redstone<'a>(env: &'a Env, client: &'a GuardedWalletClient<'a>) -> MockRedStoneClient<'a> {
    MockRedStoneClient::new(env, &client.get_guard().feed_b)
}

fn mint_to(env: &Env, token_id: &Address, to: &Address, amount: i128) {
    // mock_all_auths() in each test makes the SAC admin auth pass.
    let sac = token::StellarAssetClient::new(env, token_id);
    sac.mint(to, &amount);
}

#[test]
fn pay_happy_path() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    let token = token::Client::new(&env, &token_id);
    assert_eq!(token.balance(&vault), 100_000_000);

    client.pay(&merchant, &100_000); // 0.01 USDC
    assert_eq!(token.balance(&merchant), 100_000);
    assert_eq!(client.get_spent_today(), 100_000);
    assert_eq!(client.get_balance(), 100_000_000 - 100_000);
}

#[test]
fn pay_over_per_tx_cap_reverts() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    let token = token::Client::new(&env, &token_id);

    let res = client.try_pay(&merchant, &600_000); // cap is 500_000
    assert!(res.is_err());
    assert_eq!(token.balance(&merchant), 0);
    assert_eq!(client.get_spent_today(), 0);
}

#[test]
fn pay_wrong_recipient_reverts() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, _merchant, vault, token_id) = setup(&env);
    let stranger = Address::generate(&env);
    mint_to(&env, &token_id, &vault, 100_000_000);
    let token = token::Client::new(&env, &token_id);

    let res = client.try_pay(&stranger, &100_000);
    assert!(res.is_err());
    assert_eq!(token.balance(&stranger), 0);
}

#[test]
fn pay_over_daily_cap_reverts() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    let token = token::Client::new(&env, &token_id);

    client.pay(&merchant, &500_000);
    client.pay(&merchant, &500_000); // daily cap 1_000_000 reached
    let res = client.try_pay(&merchant, &100_000);
    assert!(res.is_err());
    assert_eq!(token.balance(&merchant), 1_000_000);
}

#[test]
fn pay_after_revoke_reverts() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    let token = token::Client::new(&env, &token_id);

    client.revoke();
    let res = client.try_pay(&merchant, &100_000);
    assert!(res.is_err());
    assert_eq!(token.balance(&merchant), 0);
}

#[test]
fn spend_resets_next_day() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);

    client.pay(&merchant, &500_000);
    assert_eq!(client.get_spent_today(), 500_000);
    env.ledger().set_timestamp(86400 * 2); // two days later
    assert_eq!(client.get_spent_today(), 0);
    client.pay(&merchant, &500_000);
    assert_eq!(client.get_spent_today(), 500_000);
}

#[test]
#[should_panic(expected = "already initialized")]
fn init_twice_panics() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, owner, _merchant, _vault, token_id) = setup(&env);
    client.init(&owner, &token_id, &500_000, &1_000_000, &0); // expiry 0 = never
}

// --- Phase 2: expiry ---

#[test]
fn pay_before_expiry_ok_after_expiry_reverts() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    // Vault expires at timestamp 1_000_000.
    client.set_expiry(&1_000_000);
    env.ledger().set_timestamp(999_999);
    client.pay(&merchant, &100_000); // just before expiry: ok
    assert_eq!(client.get_spent_today(), 100_000);
    env.ledger().set_timestamp(1_000_000);
    let res = client.try_pay(&merchant, &100_000);
    assert!(res.is_err());
    let token = token::Client::new(&env, &token_id);
    assert_eq!(token.balance(&merchant), 100_000); // no second payment
}

#[test]
fn init_with_past_expiry_blocks_pay() {
    let env = Env::default();
    env.mock_all_auths();
    let owner = Address::generate(&env);
    let merchant = Address::generate(&env);
    let token_admin = Address::generate(&env);
    let token_id = env.register_stellar_asset_contract_v2(token_admin).address();
    let contract_id = env.register(GuardedWallet, ());
    let client = GuardedWalletClient::new(&env, &contract_id);
    env.ledger().set_timestamp(2_000_000);
    // Expiry already in the past at init time: vault is born expired.
    client.init(&owner, &token_id, &500_000, &1_000_000, &1_000_000);
    // Guard must be configured so the pay fails on expiry, not on the guard.
    let reflector = env.register(MockReflector, ());
    let redstone = env.register(MockRedStone, ());
    client.set_guard(&reflector, &redstone);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &contract_id, 100_000_000);
    let res = client.try_pay(&merchant, &100_000);
    assert!(res.is_err());
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 0);
}

#[test]
fn set_expiry_to_past_blocks_pay_immediately() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    env.ledger().set_timestamp(500_000);
    client.set_expiry(&100_000); // past timestamp: cut off at once
    let res = client.try_pay(&merchant, &100_000);
    assert!(res.is_err());
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 0);
}

// --- Phase 2: limit-change delay (24h = 86400s) ---

#[test]
fn raise_cap_does_not_take_effect_before_delay() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    env.ledger().set_timestamp(1_000_000);
    // Raise per-tx cap 500k -> 800k. Pending, effective at +86400s.
    client.set_caps(&800_000, &1_000_000);
    let pending = client.get_pending_caps();
    assert_eq!(pending.per_tx_cap, Some(800_000));
    assert_eq!(pending.effective_at, 1_000_000 + 86400);
    // get_config still shows the old effective cap.
    assert_eq!(client.get_config().per_tx_cap, 500_000);
    // A 600k payment still reverts: the raise has not taken effect.
    let res = client.try_pay(&merchant, &600_000);
    assert!(res.is_err());
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 0);
    // One second before the delay elapses: still blocked.
    env.ledger().set_timestamp(1_000_000 + 86400 - 1);
    assert!(client.try_pay(&merchant, &600_000).is_err());
    // At effective_at: the raise lands and the same payment succeeds.
    env.ledger().set_timestamp(1_000_000 + 86400);
    assert_eq!(client.get_config().per_tx_cap, 800_000);
    client.pay(&merchant, &600_000);
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 600_000);
}

#[test]
fn lower_cap_takes_effect_immediately() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    env.ledger().set_timestamp(1_000_000);
    // Lower per-tx cap 500k -> 50k: immediate, no pending record.
    client.set_caps(&50_000, &1_000_000);
    assert_eq!(client.get_pending_caps().per_tx_cap, None);
    assert_eq!(client.get_config().per_tx_cap, 50_000);
    let res = client.try_pay(&merchant, &100_000);
    assert!(res.is_err());
    client.pay(&merchant, &50_000);
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 50_000);
}

#[test]
fn lower_cancels_pending_raise_and_raise_daily_waits() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    env.ledger().set_timestamp(1_000_000);
    // Raise daily cap 1M -> 2M (pending), then lower per-tx cap.
    client.set_caps(&500_000, &2_000_000);
    assert_eq!(client.get_pending_caps().daily_cap, Some(2_000_000));
    client.set_caps(&100_000, &2_000_000); // lower per-tx now; daily raise stays pending
    assert_eq!(client.get_config().per_tx_cap, 100_000);
    assert_eq!(client.get_pending_caps().daily_cap, Some(2_000_000));
    // Daily cap is still 1M before the delay elapses.
    assert_eq!(client.get_config().daily_cap, 1_000_000);
    // Cancelling: lower the daily cap below the current one.
    client.set_caps(&100_000, &500_000);
    assert_eq!(client.get_pending_caps().daily_cap, None);
    assert_eq!(client.get_config().daily_cap, 500_000);
}

// --- Phase 3: fail-closed price guard ---

#[test]
fn guard_good_price_passes() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    // Both mocks are fresh and agree (~$0.99986 vs ~$0.99984, ~2 bps).
    client.pay(&merchant, &100_000);
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 100_000);
}

#[test]
fn guard_stale_feed_blocks() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    // Ledger clock must be ahead of the mocked age, or the mock's
    // saturating timestamp math cannot express "old" (default ts is 0).
    env.ledger().set_timestamp(2_000_000);
    // Reflector tick 100_000 s old — far past the 3600 s feed-A bound.
    mock_reflector(&env, &client).set(&99_986_418_585_297, &100_000, &true);
    let res = client.try_pay(&merchant, &100_000);
    assert!(res.is_err());
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 0);
    // Restoring a fresh tick unblocks the same payment.
    mock_reflector(&env, &client).set(&99_986_418_585_297, &0, &true);
    client.pay(&merchant, &100_000);
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 100_000);
}

#[test]
fn guard_missing_reflector_price_blocks() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    // lastprice returns None: the S38 case — must block, never skip.
    mock_reflector(&env, &client).set(&0, &0, &false);
    let res = client.try_pay(&merchant, &100_000);
    assert!(res.is_err());
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 0);
}

#[test]
fn guard_missing_redstone_feed_blocks() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    // Point feed B at a contract with no read_price_data_for_feed function:
    // the cross-contract call fails, and the payment must block.
    let no_such_fn = env.register(MockReflector, ());
    client.set_guard(&client.get_guard().feed_a, &no_such_fn);
    let res = client.try_pay(&merchant, &100_000);
    assert!(res.is_err());
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 0);
}

#[test]
fn guard_divergent_prices_block() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    // RedStone at $0.90 while Reflector says ~$1.00: ~10% apart, past 2%.
    mock_redstone(&env, &client).set(&90_000_000, &0);
    let res = client.try_pay(&merchant, &100_000);
    assert!(res.is_err());
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 0);
    // Back to agreement: the same payment goes through.
    mock_redstone(&env, &client).set(&99_984_383, &0);
    client.pay(&merchant, &100_000);
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 100_000);
}

#[test]
fn guard_unconfigured_blocks() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, merchant, vault, token_id) = setup_unguarded(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    // No set_guard call: fail-closed, pay must block.
    let res = client.try_pay(&merchant, &100_000);
    assert!(res.is_err());
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 0);
}

#[test]
fn guard_zero_deviation_blocks_then_restoring_passes() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    // The two live mocks differ by ~2 bps; 0 bps tolerance blocks that.
    client.set_guard_params(&3600, &14400, &0);
    assert!(client.try_pay(&merchant, &100_000).is_err());
    // Restoring the 200 bps default unblocks the same payment.
    client.set_guard_params(&3600, &14400, &200);
    client.pay(&merchant, &100_000);
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 100_000);
}

#[test]
fn guard_absurd_price_deviation_mul_overflow_blocks_cleanly() {
    // Opus review #1 (Dec 2026): `diff * 10_000` can overflow i128 on an
    // absurd oracle price, and the contract panicked instead of blocking.
    // RedStone at 10^36 (8 decimals): diff ~ 10^36, so diff * 10_000 ~
    // 10^40 overflows i128 (~1.7e38) while the mean (~5e35) does not.
    // The pay must block with PriceGuardBlocked — not trap — and move nothing.
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    mock_redstone(&env, &client)
        .set(&1_000_000_000_000_000_000_000_000_000_000_000_000, &0);
    assert_eq!(
        client.try_pay(&merchant, &100_000),
        Err(Ok(Error::PriceGuardBlocked))
    );
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 0);
    // Restoring the true price unblocks the same payment.
    mock_redstone(&env, &client).set(&99_984_383, &0);
    client.pay(&merchant, &100_000);
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 100_000);
}

#[test]
fn guard_absurd_price_mean_add_overflow_blocks_cleanly() {
    // Same Opus #1, the sibling overflow: `a8 + b8` in the mean can
    // overflow when one feed sits at i128::MAX. RedStone at i128::MAX
    // (as u128): a8 + b8 overflows, so the pay must block cleanly.
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    mock_redstone(&env, &client).set(&(i128::MAX as u128), &0);
    assert_eq!(
        client.try_pay(&merchant, &100_000),
        Err(Ok(Error::PriceGuardBlocked))
    );
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 0);
    mock_redstone(&env, &client).set(&99_984_383, &0);
    client.pay(&merchant, &100_000);
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 100_000);
}

#[test]
fn guard_and_policy_together() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    let token = token::Client::new(&env, &token_id);
    // (a) Good price, but over the per-tx cap: policy still blocks.
    let res = client.try_pay(&merchant, &600_000);
    assert!(res.is_err());
    assert_eq!(token.balance(&merchant), 0);
    // (b) Stale price, but otherwise-valid pay: guard still blocks.
    // (Ledger clock ahead of the mocked age — see guard_stale_feed_blocks.)
    env.ledger().set_timestamp(2_000_000);
    mock_reflector(&env, &client).set(&99_986_418_585_297, &100_000, &true);
    let res = client.try_pay(&merchant, &100_000);
    assert!(res.is_err());
    assert_eq!(token.balance(&merchant), 0);
    // (c) Fresh price + within cap: pays.
    mock_reflector(&env, &client).set(&99_986_418_585_297, &0, &true);
    client.pay(&merchant, &100_000);
    assert_eq!(token.balance(&merchant), 100_000);
}

// --- Phase 3c: absolute price band ($0.95–$1.05) ---
//
// The deviation check is relative: two feeds that are wrong TOGETHER
// pass it with deviation 0. The band is the absolute check that catches
// that case. Mock prices are set in USD: Reflector takes a 14-decimal
// price, RedStone an 8-decimal one.

fn set_both_prices(env: &Env, client: &GuardedWalletClient, usd_8: i128) {
    // usd_8 is the price at 8 decimals ($0.85 = 85_000_000).
    mock_reflector(env, client).set(&(usd_8 * 1_000_000), &0, &true);
    mock_redstone(env, client).set(&(usd_8 as u128), &0);
}

#[test]
fn guard_band_both_feeds_wrong_together_blocks() {
    // THE SWOT scenario: both feeds report $0.85 while the true price is
    // $1.00. Deviation is 0, so the relative check passes — only the
    // absolute band can catch this. The pay must block.
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    set_both_prices(&env, &client, 85_000_000);
    let res = client.try_pay(&merchant, &100_000);
    assert!(res.is_err());
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 0);
    // Restoring the true price unblocks the same payment.
    set_both_prices(&env, &client, 99_984_383);
    client.pay(&merchant, &100_000);
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 100_000);
}

#[test]
fn guard_band_defaults_are_95_to_105() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    assert_eq!(client.get_guard().min_price, 95_000_000);
    assert_eq!(client.get_guard().max_price, 105_000_000);
    // The default mocks (~$0.99986 / ~$0.99984) sit inside the band.
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    client.pay(&merchant, &100_000);
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 100_000);
}

#[test]
fn guard_band_one_feed_above_blocks() {
    // Reflector $1.06, RedStone $1.05: deviation ~0.95% passes the 2%
    // relative check, so only the band blocks (on the $1.06 feed).
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    mock_reflector(&env, &client).set(&106_000_000_000_000, &0, &true);
    mock_redstone(&env, &client).set(&105_000_000, &0);
    let res = client.try_pay(&merchant, &100_000);
    assert!(res.is_err());
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 0);
}

#[test]
fn guard_band_one_feed_below_blocks() {
    // Reflector $0.94, RedStone $0.945: deviation ~0.53% passes, but
    // $0.94 is below the $0.95 floor — the band blocks.
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    mock_reflector(&env, &client).set(&94_000_000_000_000, &0, &true);
    mock_redstone(&env, &client).set(&94_500_000, &0);
    let res = client.try_pay(&merchant, &100_000);
    assert!(res.is_err());
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 0);
}

#[test]
fn guard_band_boundaries_pass() {
    // Bounds are inclusive: exactly $0.95 and exactly $1.05 both pay.
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    set_both_prices(&env, &client, 95_000_000);
    client.pay(&merchant, &100_000);
    set_both_prices(&env, &client, 105_000_000);
    client.pay(&merchant, &100_000);
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 200_000);
}

#[test]
fn guard_band_just_outside_blocks() {
    // One unit (10^-8 USD) outside either bound blocks.
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    set_both_prices(&env, &client, 94_999_999);
    assert!(client.try_pay(&merchant, &100_000).is_err());
    set_both_prices(&env, &client, 105_000_001);
    assert!(client.try_pay(&merchant, &100_000).is_err());
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 0);
}

#[test]
fn guard_band_disabled_does_not_block() {
    // set_price_band(0, 0) disables the band: both feeds at $0.85 pay
    // (deviation is still 0, and there is no band to catch it — the
    // owner opted out explicitly).
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    client.set_price_band(&0, &0);
    assert_eq!(client.get_guard().min_price, 0);
    assert_eq!(client.get_guard().max_price, 0);
    set_both_prices(&env, &client, 85_000_000);
    client.pay(&merchant, &100_000);
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 100_000);
}

#[test]
fn guard_band_set_price_band_validation() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    // min > max, min == max, and a half-disabled band are all rejected.
    assert!(client.try_set_price_band(&105_000_000, &95_000_000).is_err());
    assert!(client.try_set_price_band(&95_000_000, &95_000_000).is_err());
    assert!(client.try_set_price_band(&0, &105_000_000).is_err());
    assert!(client.try_set_price_band(&95_000_000, &0).is_err());
    // A valid wider band takes effect: both feeds at $0.85 now pay.
    client.set_price_band(&90_000_000, &110_000_000);
    assert_eq!(client.get_guard().min_price, 90_000_000);
    assert_eq!(client.get_guard().max_price, 110_000_000);
    set_both_prices(&env, &client, 85_000_000);
    assert!(client.try_pay(&merchant, &100_000).is_err());
    set_both_prices(&env, &client, 90_000_000);
    client.pay(&merchant, &100_000);
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 100_000);
}

// --- Phase 7: per-feed staleness bounds (RedStone is slow, Reflector fast) ---

#[test]
fn guard_slow_redstone_tick_passes() {
    // The live failure: RedStone USDC at 7,406 s old blocked under the old
    // single 7200 s bound even though Reflector was 106 s old. Under the
    // per-feed bounds (Reflector 3600 s, RedStone 43200 s) an 8,000 s old
    // RedStone tick with a fresh Reflector tick must PASS.
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    env.ledger().set_timestamp(2_000_000);
    mock_redstone(&env, &client).set(&99_984_383, &8_000);
    mock_reflector(&env, &client).set(&99_986_418_585_297, &60, &true);
    client.pay(&merchant, &100_000);
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 100_000);
}

#[test]
fn guard_reflector_stale_blocks_despite_fresh_redstone() {
    // The loose RedStone bound must NOT leak to Reflector: a 4,000 s old
    // Reflector tick (past its 3600 s bound) blocks even with RedStone fresh.
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    env.ledger().set_timestamp(2_000_000);
    mock_reflector(&env, &client).set(&99_986_418_585_297, &4_000, &true);
    mock_redstone(&env, &client).set(&99_984_383, &0);
    let res = client.try_pay(&merchant, &100_000);
    assert!(res.is_err());
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 0);
    // Fresh Reflector tick unblocks.
    mock_reflector(&env, &client).set(&99_986_418_585_297, &0, &true);
    client.pay(&merchant, &100_000);
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 100_000);
}

#[test]
fn guard_redstone_beyond_new_bound_still_blocks() {
    // A genuinely dead RedStone feed is still caught: 45,000 s old is past
    // even the looser 43200 s bound, so the pay must block (fail-closed).
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    env.ledger().set_timestamp(2_000_000);
    mock_redstone(&env, &client).set(&99_984_383, &45_000);
    mock_reflector(&env, &client).set(&99_986_418_585_297, &60, &true);
    let res = client.try_pay(&merchant, &100_000);
    assert!(res.is_err());
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 0);
}

#[test]
fn guard_per_feed_bounds_are_tunable_independently() {
    // set_guard_params takes (a, b, deviation): tightening Reflector's
    // bound must not change RedStone's, and vice versa.
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    env.ledger().set_timestamp(2_000_000);
    // Defaults are (3600, 43200, 200).
    assert_eq!(client.get_guard().max_staleness_a, 3600);
    assert_eq!(client.get_guard().max_staleness_b, 43200);
    // Tighten only Reflector to 60 s: a 120 s old Reflector tick now blocks.
    client.set_guard_params(&60, &14400, &200);
    mock_reflector(&env, &client).set(&99_986_418_585_297, &120, &true);
    assert!(client.try_pay(&merchant, &100_000).is_err());
    // Loosen only Reflector back: the same pay goes through, RedStone's
    // bound untouched (an 8,000 s old RedStone tick still passes).
    mock_redstone(&env, &client).set(&99_984_383, &8_000);
    client.set_guard_params(&3600, &14400, &200);
    client.pay(&merchant, &100_000);
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 100_000);
}

// --- Phase 4: per-agent session keys ---
//
// Test vault caps (from setup): per-tx 500_000 (0.05 USDC), daily
// 1_000_000 (0.10 USDC). The demo agent below is granted per-tx
// 100_000 (0.01 USDC), daily 500_000 (0.05 USDC) — inside both.

/// Grant the demo agent: per-tx 0.01 USDC, daily 0.05 USDC, never expires.
fn grant_demo_agent(client: &GuardedWalletClient, agent: &Address) {
    client.grant_agent(agent, &100_000, &500_000, &0);
}

#[test]
fn agent_grant_happy_path_and_auth_is_owner() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, owner, merchant, _vault, _token_id) = setup(&env);
    let agent = Address::generate(&env);
    assert_eq!(client.get_agent(&agent), None);

    grant_demo_agent(&client, &agent);

    // The grant required the OWNER's auth — a stranger's signature
    // could never satisfy this (see agent_grant_by_non_owner_fails).
    // NOTE: env.auths() reflects the LAST invocation, so read it here,
    // before the get_agent view call below.
    let auths = env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, owner);
    assert!(matches!(
        &auths[0].1.function,
        AuthorizedFunction::Contract((c, f, _)) if *c == _vault && *f == Symbol::new(&env, "grant_agent")
    ));

    let key: AgentKey = client.get_agent(&agent).unwrap();
    let _ = merchant;
}

#[test]
fn agent_grant_by_non_owner_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, _merchant, contract_id, _token_id) = setup(&env);
    let agent = Address::generate(&env);
    let stranger = Address::generate(&env);

    // The caller presents an auth for the STRANGER, not the owner:
    // the contract's owner.require_auth() has no matching entry.
    let res = client
        .mock_auths(&[MockAuth {
            address: &stranger,
            invoke: &MockAuthInvoke {
                contract: &contract_id,
                fn_name: "grant_agent",
                args: (agent.clone(), 100_000i128, 500_000i128, 0u64).into_val(&env),
                sub_invokes: &[],
            },
        }])
        .try_grant_agent(&agent, &100_000, &500_000, &0);
    assert!(res.is_err());
    assert_eq!(client.get_agent(&agent), None);
}

#[test]
fn agent_grant_above_vault_caps_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, _merchant, _vault, _token_id) = setup(&env);
    let agent = Address::generate(&env);

    // Per-tx cap above the vault's 500_000.
    assert_eq!(
        client.try_grant_agent(&agent, &600_000, &500_000, &0),
        Err(Ok(Error::BadCap))
    );
    // Daily cap above the vault's 1_000_000.
    assert_eq!(
        client.try_grant_agent(&agent, &100_000, &2_000_000, &0),
        Err(Ok(Error::BadCap))
    );
    // Zero caps are not grants.
    assert_eq!(
        client.try_grant_agent(&agent, &0, &500_000, &0),
        Err(Ok(Error::BadCap))
    );
    assert_eq!(client.get_agent(&agent), None);
}

#[test]
fn agent_pay_happy_path() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    let agent = Address::generate(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    grant_demo_agent(&client, &agent);
    let token = token::Client::new(&env, &token_id);

    client.agent_pay(&agent, &merchant, &100_000); // 0.01 USDC

    assert_eq!(token.balance(&merchant), 100_000);
    assert_eq!(client.get_balance(), 100_000_000 - 100_000);
    assert_eq!(client.get_spent_today(), 100_000);
    assert_eq!(client.get_agent_spent_today(&agent), 100_000);
}

#[test]
fn agent_pay_auth_is_agent_not_owner() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, owner, merchant, vault, token_id) = setup(&env);
    let agent = Address::generate(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    grant_demo_agent(&client, &agent);

    client.agent_pay(&agent, &merchant, &100_000);

    // The recorded auth tree for the pay has ONE root, and it is the
    // AGENT's — the owner's key was never asked for.
    let auths = env.auths();
    assert_eq!(auths.len(), 1);
    assert_eq!(auths[0].0, agent);
    assert_ne!(auths[0].0, owner);
    assert!(matches!(
        &auths[0].1.function,
        AuthorizedFunction::Contract((c, f, _)) if *c == vault && *f == symbol_short!("agent_pay")
    ));
}

#[test]
fn agent_pay_unregistered_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    let agent = Address::generate(&env); // never granted
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);

    assert_eq!(
        client.try_agent_pay(&agent, &merchant, &100_000),
        Err(Ok(Error::AgentNotAuthorized))
    );
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 0);
}

#[test]
fn agent_pay_after_expiry_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    let agent = Address::generate(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    client.grant_agent(&agent, &100_000, &500_000, &1_000_000);

    env.ledger().set_timestamp(999_999);
    client.agent_pay(&agent, &merchant, &100_000); // just before expiry: OK
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 100_000);

    env.ledger().set_timestamp(1_000_000);
    assert_eq!(
        client.try_agent_pay(&agent, &merchant, &100_000),
        Err(Ok(Error::AgentExpired))
    );
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 100_000);
}

#[test]
fn agent_pay_over_agent_per_tx_cap_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    let agent = Address::generate(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    grant_demo_agent(&client, &agent);

    // 200_000 is UNDER the vault's per-tx cap (500_000) but OVER the
    // agent's (100_000) — the agent cap must bind, with its own error.
    assert_eq!(
        client.try_agent_pay(&agent, &merchant, &200_000),
        Err(Ok(Error::AgentOverPerTxCap))
    );
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 0);
}

#[test]
fn agent_pay_over_agent_daily_cap_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    let agent = Address::generate(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    grant_demo_agent(&client, &agent); // daily cap 500_000

    for _ in 0..5 {
        client.agent_pay(&agent, &merchant, &100_000);
    }
    assert_eq!(client.get_agent_spent_today(&agent), 500_000);
    // The vault's daily cap (1_000_000) still has headroom — the
    // AGENT's daily cap is what blocks.
    assert_eq!(
        client.try_agent_pay(&agent, &merchant, &100_000),
        Err(Ok(Error::AgentOverDailyCap))
    );
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 500_000);
}

#[test]
fn agent_pay_revoked_fails() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    let agent = Address::generate(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    grant_demo_agent(&client, &agent);

    client.revoke_agent(&agent);
    let key: AgentKey = client.get_agent(&agent).unwrap();
    assert!(!key.allowed);

    assert_eq!(
        client.try_agent_pay(&agent, &merchant, &100_000),
        Err(Ok(Error::AgentNotAuthorized))
    );
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 0);
}

#[test]
fn agent_regrant_after_revoke_works() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    let agent = Address::generate(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    grant_demo_agent(&client, &agent);
    client.revoke_agent(&agent);

    // Re-grant with different caps: the key works again.
    client.grant_agent(&agent, &200_000, &400_000, &0);
    client.agent_pay(&agent, &merchant, &200_000);
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 200_000);
}

#[test]
fn agent_pay_enforces_guard_and_allowlist() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    let agent = Address::generate(&env);
    let stranger = Address::generate(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    grant_demo_agent(&client, &agent);

    // The mock oracles compute age as ledger_timestamp - age_secs, so
    // move the ledger clock forward first (a 0 timestamp would make
    // any age saturate to "fresh").
    env.ledger().set_timestamp(2_000_000);
    // Stale Reflector tick (age 4000 s > bound 3600 s): guard blocks
    // the agent pay exactly as it blocks an owner pay.
    mock_reflector(&env, &client).set(&99_986_418_585_297, &4000, &true);
    assert_eq!(
        client.try_agent_pay(&agent, &merchant, &100_000),
        Err(Ok(Error::PriceGuardBlocked))
    );
    mock_reflector(&env, &client).set(&99_986_418_585_297, &0, &true);

    // Non-allowlisted recipient blocks too.
    assert_eq!(
        client.try_agent_pay(&agent, &stranger, &100_000),
        Err(Ok(Error::RecipientNotAllowed))
    );
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 0);
}

#[test]
fn agent_pay_enforces_vault_daily_cap() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    let agent = Address::generate(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    grant_demo_agent(&client, &agent);

    // The OWNER fills the vault's daily cap (1_000_000) first.
    client.pay(&merchant, &500_000);
    client.pay(&merchant, &500_000);
    assert_eq!(client.get_spent_today(), 1_000_000);

    // The agent still has its own daily headroom (500_000), but the
    // VAULT cap binds — blocked with the vault's error, not the agent's.
    assert_eq!(
        client.try_agent_pay(&agent, &merchant, &100_000),
        Err(Ok(Error::OverDailyCap))
    );
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 1_000_000);
}

#[test]
fn agent_pay_owner_path_unchanged() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    let agent = Address::generate(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    grant_demo_agent(&client, &agent);

    // Granting an agent changes nothing about the owner path.
    client.pay(&merchant, &500_000);
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 500_000);
    assert_eq!(client.get_spent_today(), 500_000);
    assert_eq!(client.get_agent_spent_today(&agent), 0);

    // And the agent can still pay afterwards.
    client.agent_pay(&agent, &merchant, &100_000);
    assert_eq!(token::Client::new(&env, &token_id).balance(&merchant), 600_000);
}

#[test]
fn agent_spent_resets_next_day() {
    let env = Env::default();
    env.mock_all_auths();
    let (client, _owner, merchant, vault, token_id) = setup(&env);
    let agent = Address::generate(&env);
    client.add_recipient(&merchant);
    mint_to(&env, &token_id, &vault, 100_000_000);
    grant_demo_agent(&client, &agent);

    client.agent_pay(&agent, &merchant, &100_000);
    assert_eq!(client.get_agent_spent_today(&agent), 100_000);
    env.ledger().set_timestamp(86400 * 2); // two days later
    assert_eq!(client.get_agent_spent_today(&agent), 0);
    client.agent_pay(&agent, &merchant, &100_000);
    assert_eq!(client.get_agent_spent_today(&agent), 100_000);
}
