//! Tests for the bare vault. Run with `cargo test`.
//! All amounts are in the token's smallest units (testnet USDC: 7 decimals,
//! so 0.01 USDC = 100_000).

use soroban_sdk::{
    testutils::{Address as _, Ledger},
    token, Address, Env,
};

use crate::{GuardedWallet, GuardedWalletClient};

fn setup(env: &Env) -> (GuardedWalletClient, Address, Address, Address, Address) {
    let owner = Address::generate(env);
    let merchant = Address::generate(env);
    let token_admin = Address::generate(env);
    let token_id = env.register_stellar_asset_contract_v2(token_admin).address();
    let contract_id = env.register(GuardedWallet, ());
    let client = GuardedWalletClient::new(env, &contract_id);
    // per-tx cap 0.05 USDC (500_000), daily cap 0.10 USDC (1_000_000)
    client.init(&owner, &token_id, &500_000, &1_000_000, &0); // expiry 0 = never
    (client, owner, merchant, contract_id, token_id)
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
