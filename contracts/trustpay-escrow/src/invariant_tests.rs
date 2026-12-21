#![cfg(test)]

use super::*;
use proptest::{
    prelude::*,
    test_runner::{Config, RngSeed, TestRunner},
};
use soroban_sdk::{testutils::Address as _, testutils::Ledger as _, token};

#[test]
fn randomized_multi_project_actions_preserve_token_conservation() {
    let mut runner = TestRunner::new(Config {
        cases: 1,
        rng_seed: RngSeed::Fixed(0x5452_5553_5450_4159),
        ..Config::default()
    });
    let traces = prop::collection::vec(prop::collection::vec(any::<u8>(), 1..7), 250..251);

    runner
        .run(&traces, |traces| {
            let env = Env::default();
            env.mock_all_auths();
            env.ledger().set_timestamp(1);

            let contract_id = env.register_contract(None, TrustPayEscrow);
            let escrow = TrustPayEscrowClient::new(&env, &contract_id);
            let admin = Address::generate(&env);
            let oracle = Address::generate(&env);
            let client = Address::generate(&env);
            let freelancer = Address::generate(&env);
            let arbiter = Address::generate(&env);
            escrow.initialize(&admin, &Some(oracle.clone()));

            let token_admin = Address::generate(&env);
            let token_id = env.register_stellar_asset_contract(token_admin);
            let token_admin_client = token::StellarAssetClient::new(&env, &token_id);
            let token_client = token::Client::new(&env, &token_id);
            token_admin_client.mint(&client, &250);
            token_admin_client.mint(&oracle, &100_000);
            let initial_supply = 100_250_i128;

            let mut amounts = Vec::new(&env);
            for _ in 0..MAX_MILESTONES_PER_PROJECT {
                amounts.push_back(1);
            }
            let supply_is_conserved = || {
                token_client.balance(&client)
                    + token_client.balance(&freelancer)
                    + token_client.balance(&oracle)
                    + token_client.balance(&admin)
                    + token_client.balance(&contract_id)
                    == initial_supply
            };

            let first_project = escrow.create_project(
                &client,
                &Some(freelancer.clone()),
                &arbiter,
                &token_id,
                &amounts,
                &true,
            );
            prop_assert_eq!(token_client.balance(&contract_id), 50);
            prop_assert_eq!(escrow.get_locked_liability(&token_id), 50);
            prop_assert!(supply_is_conserved());

            let second_project = escrow.create_project(
                &client,
                &Some(freelancer.clone()),
                &arbiter,
                &token_id,
                &amounts,
                &true,
            );
            prop_assert_eq!(token_client.balance(&contract_id), 100);
            prop_assert_eq!(escrow.get_locked_liability(&token_id), 100);
            prop_assert!(supply_is_conserved());

            let unassigned_project =
                escrow.create_project(&client, &None, &arbiter, &token_id, &amounts, &true);
            prop_assert_eq!(token_client.balance(&contract_id), 150);
            prop_assert_eq!(escrow.get_locked_liability(&token_id), 150);
            prop_assert!(supply_is_conserved());
            let mut project_ids = Vec::new(&env);
            project_ids.push_back(first_project);
            project_ids.push_back(second_project);
            project_ids.push_back(unassigned_project);

            for (trace_index, actions) in traces.iter().enumerate() {
                for (step, &action) in actions.iter().enumerate() {
                    let project_index = (trace_index + step) % project_ids.len() as usize;
                    let project_id = project_ids
                        .get(project_index as u32)
                        .expect("Selected project must exist");
                    let milestone_index =
                        (u32::from(action) * 37 + trace_index as u32 + step as u32)
                            % MAX_MILESTONES_PER_PROJECT;

                    match action % 9 {
                        0 => {
                            let hash = String::from_str(&env, "deliverable");
                            let _ =
                                escrow.try_submit_milestone(&project_id, &milestone_index, &hash);
                        }
                        1 => {
                            let _ = escrow.try_request_revision(&project_id, &milestone_index);
                        }
                        2 => {
                            let _ =
                                escrow.try_approve_milestone(&project_id, &milestone_index, &None);
                        }
                        3 => {
                            env.ledger().set_timestamp(
                                env.ledger()
                                    .timestamp()
                                    .saturating_add(7 * 24 * 60 * 60 + 1),
                            );
                            let _ = escrow.try_auto_release_milestone(
                                &project_id,
                                &milestone_index,
                                &None,
                            );
                        }
                        4 => {
                            let amount = i128::from(action % 5 + 1);
                            let _ = escrow.try_accrue_yield(&oracle, &project_id, &amount);
                        }
                        5 => {
                            let caller = if project_index == 2 || action & 0x10 == 0 {
                                client.clone()
                            } else {
                                freelancer.clone()
                            };
                            let _ = escrow.try_raise_dispute(&caller, &project_id);
                        }
                        6 => {
                            env.ledger().set_timestamp(
                                env.ledger()
                                    .timestamp()
                                    .saturating_add(14 * 24 * 60 * 60 + 1),
                            );
                            let _ = escrow.try_resolve_dispute_timeout(&project_id, &true, &None);
                        }
                        7 => {
                            let _ = escrow.try_cancel_unassigned_project(&project_id);
                        }
                        _ if project_ids.len() < 5 => {
                            let freelancer_option = if action & 0x10 == 0 {
                                Some(freelancer.clone())
                            } else {
                                None
                            };
                            let new_project = escrow.create_project(
                                &client,
                                &freelancer_option,
                                &arbiter,
                                &token_id,
                                &amounts,
                                &true,
                            );
                            project_ids.push_back(new_project);
                        }
                        _ => {}
                    }

                    let mut expected_contract_balance = 0_i128;
                    for id in project_ids.iter() {
                        let project = escrow.get_project(&id);
                        expected_contract_balance +=
                            project.remaining_amount + project.accrued_yield;
                        if project.state == ProjectState::Completed
                            || project.state == ProjectState::Cancelled
                        {
                            prop_assert_eq!(project.remaining_amount, 0);
                            prop_assert_eq!(project.accrued_yield, 0);
                        }
                    }
                    prop_assert_eq!(
                        token_client.balance(&contract_id),
                        expected_contract_balance
                    );
                    prop_assert_eq!(
                        escrow.get_locked_liability(&token_id),
                        expected_contract_balance
                    );
                    prop_assert!(supply_is_conserved());
                }
            }

            Ok(())
        })
        .expect("randomized escrow invariant traces failed");
}
