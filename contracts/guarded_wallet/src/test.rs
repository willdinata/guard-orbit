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
    client.init(&owner, &token_id, &500_000, &1_000_000);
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
    client.init(&owner, &token_id, &500_000, &1_000_000);
}
