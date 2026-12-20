#![no_std]
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, symbol_short, token, Address, Env, String,
    Vec,
};

#[cfg(test)]
mod test;

#[cfg(test)]
mod sequential_test;

/// TTL thresholds and bump amounts (in ledgers, ~5s per ledger).
/// Stellar Mainnet caps a single entry TTL at 3,110,400 ledgers (~180 days).
pub const INSTANCE_LIFETIME_THRESHOLD: u32 = 17_280; // ~1 day
pub const INSTANCE_BUMP_AMOUNT: u32 = 518_400; // ~30 days
pub const PROJECT_LIFETIME_THRESHOLD: u32 = 34_560; // ~2 days
pub const PROJECT_BUMP_AMOUNT: u32 = 1_555_200; // ~90 days

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq, PartialOrd, Ord)]
#[repr(u32)]
pub enum EscrowError {
    AlreadyInitialized = 1,
    ProjectNotFound = 2,
    ProjectNotActive = 3,
    ProjectNotDisputed = 4,
    MilestoneNotFound = 5,
    MilestoneNotPending = 6,
    MilestoneNotSubmitted = 7,
    InvalidMilestoneState = 8,
    InvalidMilestoneAmount = 9,
    InvalidTotalAmount = 10,
    InsufficientEscrowBalance = 11,
    InsufficientBalance = 12,
    Unauthorized = 13,
    AdminNotSet = 14,
    OracleNotAuthorized = 15,
    InvalidArbiterPanel = 16,
    ArbitersMustBeDistinct = 17,
    ArbiterNotAuthorized = 18,
    MultisigThresholdEnabled = 19,
    FreelancerNotAssigned = 20,
    FreelancerAlreadyAssigned = 21,
    CannotCancelAssigned = 22,
    EmptyDeliverableHash = 23,
    NoRevisionsRemaining = 24,
    PreviousMilestoneNotApproved = 25,
    TimelockNotExpired = 26,
    DeadlineNotSet = 27,
    DeadlineMustBeFuture = 28,
    DeadlineMustBeLater = 29,
    GracePeriodNotElapsed = 30,
    MilestoneSubmittedForReview = 31,
    NoPendingFunds = 32,
    YieldNotEnabled = 33,
    InvalidYieldAmount = 34,
    InvalidResolutionAmount = 35,
    ResolutionExceedsBalance = 36,
    ResolutionMustMatchRemaining = 37,
    DisputeTimeoutNotElapsed = 38,
    DisputeTimestampNotSet = 39,
    ApprovedArbitersEmpty = 40,
    ArithmeticOverflow = 41,
    TreasuryNotConfigured = 42,
    InvalidCancellationSplit = 43,
    CancellationProposalNotFound = 44,
    CancellationNotProposedByCaller = 45,
    CancellationSelfAccept = 46,
    CancellationCounterpartyUnauthorized = 47,
    NoFundsToRefund = 48,
    AlreadyVoted = 49,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum ProjectState {
    Active,
    Disputed,
    Completed,
    Cancelled,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub enum MilestoneState {
    Pending,
    Submitted,
    InRevision,
    Approved,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Milestone {
    pub amount: i128,
    pub state: MilestoneState,
    pub submitted_at: u64,
    pub deliverable_hash: Option<String>,
    pub revisions_remaining: u32,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct DisputeRulingProposal {
    pub client_amount: i128,
    pub freelancer_amount: i128,
    pub votes: Vec<Address>,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct CancellationProposal {
    pub proposed_by: Address,
    pub client_refund: i128,
    pub freelancer_payout: i128,
}

#[contracttype]
#[derive(Clone, Debug, Eq, PartialEq)]
pub struct Project {
    pub client: Address,
    pub freelancer: Option<Address>,
    pub arbiter: Address,
    pub token: Address,
    pub total_amount: i128,
    pub remaining_amount: i128,
    pub milestones: Vec<Milestone>,
    pub state: ProjectState,
    pub yield_enabled: bool,
    pub principal_liquid: i128,
    pub principal_blend: i128,
    pub accrued_yield: i128,
    pub arbiters: Vec<Address>,
    pub dispute_raised_at: u64,
    pub deadline: Option<u64>,
    pub use_global_arbiter_pool: bool,
    pub sequential_milestones: bool,
}

#[contracttype]
pub enum DataKey {
    Project(u64),
    ProjectCount,
    Admin,
    Oracle,
    Treasury,
    ApprovedArbiters,
    DisputeProposal(u64),
    CancellationProposal(u64),
    LockedLiability(Address),
}

#[contract]
pub struct TrustPayEscrow;

#[contractimpl]
impl TrustPayEscrow {
    pub fn initialize(env: Env, admin: Address, oracle: Option<Address>) -> Result<(), EscrowError> {
        if env.storage().instance().has(&DataKey::Admin) {
            return Err(EscrowError::AlreadyInitialized);
        }
        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &admin);
        env.storage().instance().set(&DataKey::Treasury, &admin);
        if let Some(o) = oracle {
            env.storage().instance().set(&DataKey::Oracle, &o);
        }
        extend_instance_ttl(&env);
        Ok(())
    }

    pub fn set_admin(env: Env, new_admin: Address) -> Result<(), EscrowError> {
        let admin = require_admin(&env)?;
        admin.require_auth();
        env.storage().instance().set(&DataKey::Admin, &new_admin);
        extend_instance_ttl(&env);
        Ok(())
    }

    pub fn set_oracle(env: Env, oracle: Address) -> Result<(), EscrowError> {
        let admin = require_admin(&env)?;
        admin.require_auth();
        env.storage().instance().set(&DataKey::Oracle, &oracle);
        extend_instance_ttl(&env);
        Ok(())
    }

    pub fn get_admin(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::Admin)
    }

    pub fn get_oracle(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::Oracle)
    }

    pub fn set_treasury(env: Env, treasury: Address) -> Result<(), EscrowError> {
        let admin = require_admin(&env)?;
        admin.require_auth();
        env.storage().instance().set(&DataKey::Treasury, &treasury);
        extend_instance_ttl(&env);
        Ok(())
    }

    pub fn get_treasury(env: Env) -> Option<Address> {
        env.storage().instance().get(&DataKey::Treasury)
    }

    pub fn set_approved_arbiters(env: Env, arbiters: Vec<Address>) -> Result<(), EscrowError> {
        let admin = require_admin(&env)?;
        admin.require_auth();
        if arbiters.len() == 0 {
            return Err(EscrowError::ApprovedArbitersEmpty);
        }
        env.storage()
            .instance()
            .set(&DataKey::ApprovedArbiters, &arbiters);
        extend_instance_ttl(&env);
        Ok(())
    }

    pub fn get_approved_arbiters(env: Env) -> Vec<Address> {
        env.storage()
            .instance()
            .get(&DataKey::ApprovedArbiters)
            .unwrap_or_else(|| Vec::new(&env))
    }

    pub fn add_approved_arbiter(env: Env, arbiter: Address) -> Result<(), EscrowError> {
        let admin = require_admin(&env)?;
        admin.require_auth();
        let mut list: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::ApprovedArbiters)
            .unwrap_or_else(|| Vec::new(&env));
        for existing in list.iter() {
            if existing == arbiter {
                return Ok(());
            }
        }
        list.push_back(arbiter);
        env.storage()
            .instance()
            .set(&DataKey::ApprovedArbiters, &list);
        extend_instance_ttl(&env);
        Ok(())
    }

    pub fn remove_approved_arbiter(env: Env, arbiter: Address) -> Result<(), EscrowError> {
        let admin = require_admin(&env)?;
        admin.require_auth();
        let list: Vec<Address> = env
            .storage()
            .instance()
            .get(&DataKey::ApprovedArbiters)
            .unwrap_or_else(|| Vec::new(&env));
        let mut new_list = Vec::new(&env);
        for existing in list.iter() {
            if existing != arbiter {
                new_list.push_back(existing);
            }
        }
        env.storage()
            .instance()
            .set(&DataKey::ApprovedArbiters, &new_list);
        extend_instance_ttl(&env);
        Ok(())
    }

    pub fn set_project_arbiters(
        env: Env,
        project_id: u64,
        arbiters: Vec<Address>,
    ) -> Result<(), EscrowError> {
        let mut project = load_project(&env, project_id)?;
        project.client.require_auth();
        if let Some(ref freelancer) = project.freelancer {
            freelancer.require_auth();
        }
        if arbiters.len() < 2 {
            return Err(EscrowError::InvalidArbiterPanel);
        }
        if project.state != ProjectState::Active {
            return Err(EscrowError::ProjectNotActive);
        }

        project.arbiters = arbiters.clone();
        if let Some(first) = arbiters.get(0) {
            project.arbiter = first;
        }
        save_project(&env, project_id, &project);

        env.events().publish(
            (symbol_short!("project"), symbol_short!("arbiters")),
            (project_id, arbiters),
        );
        Ok(())
    }

    /// Opts a project into (or out of) the global ApprovedArbiters pool.
    /// When disabled (the default), only the project's own arbiters may rule.
    pub fn set_use_global_arbiter_pool(
        env: Env,
        project_id: u64,
        enabled: bool,
    ) -> Result<(), EscrowError> {
        let mut project = load_project(&env, project_id)?;
        project.client.require_auth();
        if project.state != ProjectState::Active {
            return Err(EscrowError::ProjectNotActive);
        }
        project.use_global_arbiter_pool = enabled;
        save_project(&env, project_id, &project);
        Ok(())
    }

    /// Enables or disables sequential milestone submission for an active project.
    /// When enabled, milestone `k` cannot be submitted until milestone `k - 1` is approved.
    pub fn set_sequential_mode(
        env: Env,
        project_id: u64,
        enabled: bool,
    ) -> Result<(), EscrowError> {
        let mut project = load_project(&env, project_id)?;
        project.client.require_auth();
        if project.state != ProjectState::Active {
            return Err(EscrowError::ProjectNotActive);
        }
        project.sequential_milestones = enabled;
        save_project(&env, project_id, &project);
        Ok(())
    }

    pub fn is_authorized_arbiter(
        env: Env,
        project_id: u64,
        arbiter: Address,
    ) -> Result<bool, EscrowError> {
        let project = load_project(&env, project_id)?;
        Ok(check_authorized_arbiter(&env, &project, &arbiter))
    }

    pub fn create_project_multisig(
        env: Env,
        client: Address,
        freelancer: Option<Address>,
        arbiters: Vec<Address>,
        token: Address,
        milestone_amounts: Vec<i128>,
        yield_enabled: bool,
    ) -> Result<u64, EscrowError> {
        if arbiters.len() < 2 {
            return Err(EscrowError::InvalidArbiterPanel);
        }
        let primary_arbiter = arbiters.get(0).ok_or(EscrowError::InvalidArbiterPanel)?;
        let project_id = Self::create_project(
            env.clone(),
            client,
            freelancer,
            primary_arbiter,
            token,
            milestone_amounts,
            yield_enabled,
        )?;
        let mut project = load_project(&env, project_id)?;
        project.arbiters = arbiters;
        save_project(&env, project_id, &project);
        Ok(project_id)
    }

    pub fn create_project(
        env: Env,
        client: Address,
        freelancer: Option<Address>,
        arbiter: Address,
        token: Address,
        milestone_amounts: Vec<i128>,
        yield_enabled: bool,
    ) -> Result<u64, EscrowError> {
        client.require_auth();

        let mut total_amount: i128 = 0;
        let mut milestones = Vec::new(&env);

        for amount in milestone_amounts.iter() {
            if amount <= 0 {
                return Err(EscrowError::InvalidMilestoneAmount);
            }
            total_amount = total_amount
                .checked_add(amount)
                .ok_or(EscrowError::ArithmeticOverflow)?;
            milestones.push_back(Milestone {
                amount,
                state: MilestoneState::Pending,
                submitted_at: 0,
                deliverable_hash: None,
                revisions_remaining: 2,
            });
        }

        if total_amount <= 0 {
            return Err(EscrowError::InvalidTotalAmount);
        }

        // Transfer total funds from client to contract
        let token_client = token::Client::new(&env, &token);
        token_client.transfer(&client, &env.current_contract_address(), &total_amount);
        add_locked_liability(&env, &token, total_amount)?;
        assert_token_solvency(&env, &token)?;

        // Principal split calculation (overflow-safe 70/30)
        let (principal_blend, principal_liquid) = if yield_enabled {
            split_70_30(total_amount)?
        } else {
            (0, total_amount)
        };

        let mut arbiters = Vec::new(&env);
        arbiters.push_back(arbiter.clone());

        let project = Project {
            client: client.clone(),
            freelancer,
            arbiter,
            token,
            total_amount,
            remaining_amount: total_amount,
            milestones,
            state: ProjectState::Active,
            yield_enabled,
            principal_liquid,
            principal_blend,
            accrued_yield: 0,
            arbiters,
            dispute_raised_at: 0,
            deadline: None,
            use_global_arbiter_pool: false,
            sequential_milestones: false,
        };

        let count: u64 = env
            .storage()
            .instance()
            .get(&DataKey::ProjectCount)
            .unwrap_or(0);
        let project_id = count
            .checked_add(1)
            .ok_or(EscrowError::ArithmeticOverflow)?;

        save_project(&env, project_id, &project);
        env.storage().instance().set(&DataKey::ProjectCount, &project_id);
        extend_instance_ttl(&env);

        env.events().publish(
            (symbol_short!("project"), symbol_short!("created")),
            (project_id, client, total_amount),
        );

        Ok(project_id)
    }

    /// Creates a project with an optional on-chain deadline timestamp.
    pub fn create_project_with_deadline(
        env: Env,
        client: Address,
        freelancer: Option<Address>,
        arbiter: Address,
        token: Address,
        milestone_amounts: Vec<i128>,
        yield_enabled: bool,
        deadline: Option<u64>,
    ) -> Result<u64, EscrowError> {
        if let Some(d) = deadline {
            if d <= env.ledger().timestamp() {
                return Err(EscrowError::DeadlineMustBeFuture);
            }
        }
        let project_id = Self::create_project(
            env.clone(),
            client,
            freelancer,
            arbiter,
            token,
            milestone_amounts,
            yield_enabled,
        )?;
        if deadline.is_some() {
            let mut project = load_project(&env, project_id)?;
            project.deadline = deadline;
            save_project(&env, project_id, &project);
        }
        Ok(project_id)
    }

    /// Sets or extends the on-chain project deadline forward. Only callable by project.client.
    pub fn extend_deadline(
        env: Env,
        project_id: u64,
        new_deadline: u64,
    ) -> Result<(), EscrowError> {
        let mut project = load_project(&env, project_id)?;
        project.client.require_auth();
        if project.state != ProjectState::Active {
            return Err(EscrowError::ProjectNotActive);
        }
        if new_deadline <= env.ledger().timestamp() {
            return Err(EscrowError::DeadlineMustBeFuture);
        }

        if let Some(current_deadline) = project.deadline {
            if new_deadline <= current_deadline {
                return Err(EscrowError::DeadlineMustBeLater);
            }
        }

        project.deadline = Some(new_deadline);
        save_project(&env, project_id, &project);

        env.events().publish(
            (symbol_short!("project"), symbol_short!("deadline")),
            (project_id, new_deadline),
        );
        Ok(())
    }

    /// Allows the client to reclaim remaining unsubmitted Pending milestone funds after
    /// deadline + 7-day grace period, provided no milestone is currently Submitted for review.
    pub fn claim_expired_pending_funds(env: Env, project_id: u64) -> Result<(), EscrowError> {
        let mut project = load_project(&env, project_id)?;
        project.client.require_auth();
        if project.state != ProjectState::Active {
            return Err(EscrowError::ProjectNotActive);
        }

        let deadline = project.deadline.ok_or(EscrowError::DeadlineNotSet)?;
        let grace_period: u64 = 7 * 24 * 60 * 60; // 7 days in seconds (604,800s)
        let expiry = deadline
            .checked_add(grace_period)
            .ok_or(EscrowError::ArithmeticOverflow)?;
        if env.ledger().timestamp() <= expiry {
            return Err(EscrowError::GracePeriodNotElapsed);
        }

        let mut pending_refund: i128 = 0;
        for m in project.milestones.iter() {
            if m.state == MilestoneState::Submitted {
                return Err(EscrowError::MilestoneSubmittedForReview);
            }
            if m.state == MilestoneState::Pending || m.state == MilestoneState::InRevision {
                pending_refund = pending_refund
                    .checked_add(m.amount)
                    .ok_or(EscrowError::ArithmeticOverflow)?;
            }
        }

        if pending_refund <= 0 || pending_refund > project.remaining_amount {
            return Err(EscrowError::NoPendingFunds);
        }

        project.remaining_amount = project
            .remaining_amount
            .checked_sub(pending_refund)
            .ok_or(EscrowError::ArithmeticOverflow)?;
        project.state = ProjectState::Completed;

        let token_client = token::Client::new(&env, &project.token);
        token_client.transfer(
            &env.current_contract_address(),
            &project.client,
            &pending_refund,
        );

        let mut total_out = pending_refund;
        if project.yield_enabled && project.accrued_yield > 0 {
            let (client_yield, platform_yield) = split_70_30(project.accrued_yield)?;
            if client_yield > 0 {
                token_client.transfer(
                    &env.current_contract_address(),
                    &project.client,
                    &client_yield,
                );
            }
            if platform_yield > 0 {
                let platform_recipient = treasury_recipient(&env)?;
                token_client.transfer(
                    &env.current_contract_address(),
                    &platform_recipient,
                    &platform_yield,
                );
            }
            total_out = total_out
                .checked_add(project.accrued_yield)
                .ok_or(EscrowError::ArithmeticOverflow)?;
            project.accrued_yield = 0;
        }

        sub_locked_liability(&env, &project.token, total_out)?;
        assert_token_solvency(&env, &project.token)?;

        save_project(&env, project_id, &project);

        env.events().publish(
            (symbol_short!("project"), symbol_short!("expired")),
            (project_id, pending_refund),
        );
        Ok(())
    }

    /// Atomic deposit-on-award (Option A): locks funds and binds winning freelancer in one atomic transaction.
    pub fn lock_escrow(
        env: Env,
        client: Address,
        freelancer: Address,
        arbiter: Address,
        token: Address,
        milestone_amounts: Vec<i128>,
        yield_enabled: bool,
    ) -> Result<u64, EscrowError> {
        Self::create_project(
            env,
            client,
            Some(freelancer),
            arbiter,
            token,
            milestone_amounts,
            yield_enabled,
        )
    }

    /// Assigns the winning freelancer to an upfront-funded unassigned project (Option B).
    pub fn assign_freelancer(
        env: Env,
        project_id: u64,
        freelancer: Address,
    ) -> Result<(), EscrowError> {
        let mut project = load_project(&env, project_id)?;
        project.client.require_auth();
        if project.state != ProjectState::Active {
            return Err(EscrowError::ProjectNotActive);
        }
        if project.freelancer.is_some() {
            return Err(EscrowError::FreelancerAlreadyAssigned);
        }

        project.freelancer = Some(freelancer.clone());
        save_project(&env, project_id, &project);

        env.events().publish(
            (symbol_short!("project"), symbol_short!("assigned")),
            (project_id, freelancer),
        );
        Ok(())
    }

    /// Cancels an unassigned project and refunds 100% of deposited escrow funds to the client.
    /// Only callable by the client before any freelancer has been assigned.
    pub fn cancel_unassigned_project(env: Env, project_id: u64) -> Result<(), EscrowError> {
        let mut project = load_project(&env, project_id)?;
        project.client.require_auth();
        if project.state != ProjectState::Active {
            return Err(EscrowError::ProjectNotActive);
        }
        if project.freelancer.is_some() {
            return Err(EscrowError::CannotCancelAssigned);
        }

        let refund_amount = project.remaining_amount;
        if refund_amount <= 0 {
            return Err(EscrowError::NoFundsToRefund);
        }

        project.remaining_amount = 0;
        project.state = ProjectState::Completed;

        let token_client = token::Client::new(&env, &project.token);
        token_client.transfer(
            &env.current_contract_address(),
            &project.client,
            &refund_amount,
        );

        let mut total_out = refund_amount;
        if project.yield_enabled && project.accrued_yield > 0 {
            token_client.transfer(
                &env.current_contract_address(),
                &project.client,
                &project.accrued_yield,
            );
            total_out = total_out
                .checked_add(project.accrued_yield)
                .ok_or(EscrowError::ArithmeticOverflow)?;
            project.accrued_yield = 0;
        }

        sub_locked_liability(&env, &project.token, total_out)?;
        assert_token_solvency(&env, &project.token)?;

        save_project(&env, project_id, &project);

        env.events().publish(
            (symbol_short!("project"), symbol_short!("cancelled")),
            (project_id, refund_amount),
        );
        Ok(())
    }

    // ---------------------------------------------------------------------
    // Mutual cancellation & negotiated partial refund (Issue #402)
    // ---------------------------------------------------------------------

    /// Proposes a mutual cancellation with an agreed split of `remaining_amount`.
    /// Either the assigned client or freelancer may propose.
    pub fn propose_mutual_cancellation(
        env: Env,
        proposer: Address,
        project_id: u64,
        client_refund: i128,
        freelancer_payout: i128,
    ) -> Result<(), EscrowError> {
        proposer.require_auth();
        let project = load_project(&env, project_id)?;
        if project.state != ProjectState::Active {
            return Err(EscrowError::ProjectNotActive);
        }
        let freelancer = project
            .freelancer
            .clone()
            .ok_or(EscrowError::FreelancerNotAssigned)?;
        if proposer != project.client && proposer != freelancer {
            return Err(EscrowError::Unauthorized);
        }
        validate_cancellation_split(&project, client_refund, freelancer_payout)?;

        let proposal = CancellationProposal {
            proposed_by: proposer.clone(),
            client_refund,
            freelancer_payout,
        };
        let key = DataKey::CancellationProposal(project_id);
        env.storage().persistent().set(&key, &proposal);
        extend_proposal_ttl(&env, &key);
        extend_instance_ttl(&env);

        env.events().publish(
            (symbol_short!("project"), symbol_short!("canc_prop")),
            (project_id, proposer),
        );
        Ok(())
    }

    /// Accepts a pending mutual cancellation proposal as the counterparty.
    pub fn accept_mutual_cancellation(
        env: Env,
        accepter: Address,
        project_id: u64,
    ) -> Result<(), EscrowError> {
        accepter.require_auth();
        let mut project = load_project(&env, project_id)?;
        if project.state != ProjectState::Active {
            return Err(EscrowError::ProjectNotActive);
        }
        let freelancer = project
            .freelancer
            .clone()
            .ok_or(EscrowError::FreelancerNotAssigned)?;
        let proposal: CancellationProposal = env
            .storage()
            .persistent()
            .get(&DataKey::CancellationProposal(project_id))
            .ok_or(EscrowError::CancellationProposalNotFound)?;

        if proposal.proposed_by == accepter {
            return Err(EscrowError::CancellationSelfAccept);
        }
        let is_counterparty = (proposal.proposed_by == project.client && accepter == freelancer)
            || (proposal.proposed_by == freelancer && accepter == project.client);
        if !is_counterparty {
            return Err(EscrowError::CancellationCounterpartyUnauthorized);
        }
        validate_cancellation_split(&project, proposal.client_refund, proposal.freelancer_payout)?;

        execute_mutual_cancellation(
            &env,
            &mut project,
            project_id,
            proposal.client_refund,
            proposal.freelancer_payout,
            &freelancer,
        )
    }

    /// Revokes an unaccepted mutual cancellation proposal. Only the proposer may revoke.
    pub fn revoke_mutual_cancellation(
        env: Env,
        proposer: Address,
        project_id: u64,
    ) -> Result<(), EscrowError> {
        proposer.require_auth();
        let _project = load_project(&env, project_id)?;
        let proposal: CancellationProposal = env
            .storage()
            .persistent()
            .get(&DataKey::CancellationProposal(project_id))
            .ok_or(EscrowError::CancellationProposalNotFound)?;
        if proposal.proposed_by != proposer {
            return Err(EscrowError::CancellationNotProposedByCaller);
        }
        env.storage()
            .persistent()
            .remove(&DataKey::CancellationProposal(project_id));

        env.events().publish(
            (symbol_short!("project"), symbol_short!("canc_rev")),
            (project_id, proposer),
        );
        Ok(())
    }

    /// Atomic single-transaction mutual cancellation. Both client and freelancer must authorize.
    /// `caller` must be one of the two parties.
    pub fn mutual_cancel(
        env: Env,
        caller: Address,
        project_id: u64,
        client_refund: i128,
        freelancer_payout: i128,
    ) -> Result<(), EscrowError> {
        caller.require_auth();
        let mut project = load_project(&env, project_id)?;
        if project.state != ProjectState::Active {
            return Err(EscrowError::ProjectNotActive);
        }
        let freelancer = project
            .freelancer
            .clone()
            .ok_or(EscrowError::FreelancerNotAssigned)?;
        if caller != project.client && caller != freelancer {
            return Err(EscrowError::Unauthorized);
        }
        // Dual authorization: both counterparties sign off on the split.
        project.client.require_auth();
        freelancer.require_auth();
        validate_cancellation_split(&project, client_refund, freelancer_payout)?;

        execute_mutual_cancellation(
            &env,
            &mut project,
            project_id,
            client_refund,
            freelancer_payout,
            &freelancer,
        )
    }

    pub fn get_cancellation_proposal(
        env: Env,
        project_id: u64,
    ) -> Option<CancellationProposal> {
        env.storage()
            .persistent()
            .get(&DataKey::CancellationProposal(project_id))
    }

    pub fn get_project(env: Env, project_id: u64) -> Result<Project, EscrowError> {
        let project = load_project(&env, project_id)?;
        extend_project_ttl_internal(&env, project_id);
        extend_instance_ttl(&env);
        Ok(project)
    }

    /// Permissionless TTL extension for long-running escrow projects.
    pub fn extend_project_ttl(env: Env, project_id: u64) -> Result<(), EscrowError> {
        if !env
            .storage()
            .persistent()
            .has(&DataKey::Project(project_id))
        {
            return Err(EscrowError::ProjectNotFound);
        }
        extend_project_ttl_internal(&env, project_id);
        extend_instance_ttl(&env);
        Ok(())
    }

    pub fn get_locked_liability(env: Env, token: Address) -> i128 {
        get_locked_liability(&env, &token)
    }

    pub fn accrue_yield(
        env: Env,
        caller: Address,
        project_id: u64,
        yield_amount: i128,
    ) -> Result<(), EscrowError> {
        caller.require_auth();
        if yield_amount <= 0 {
            return Err(EscrowError::InvalidYieldAmount);
        }

        let admin_opt: Option<Address> = env.storage().instance().get(&DataKey::Admin);
        let oracle_opt: Option<Address> = env.storage().instance().get(&DataKey::Oracle);

        let mut project = load_project(&env, project_id)?;

        let is_oracle = oracle_opt.as_ref().map_or(false, |o| o == &caller);
        let is_admin = admin_opt.as_ref().map_or(false, |a| a == &caller);

        if !(is_oracle || (oracle_opt.is_none() && is_admin)) {
            return Err(EscrowError::OracleNotAuthorized);
        }
        if !project.yield_enabled {
            return Err(EscrowError::YieldNotEnabled);
        }
        if project.state != ProjectState::Active && project.state != ProjectState::Disputed {
            return Err(EscrowError::ProjectNotActive);
        }

        let token_client = token::Client::new(&env, &project.token);
        token_client.transfer(&caller, &env.current_contract_address(), &yield_amount);

        project.accrued_yield = project
            .accrued_yield
            .checked_add(yield_amount)
            .ok_or(EscrowError::ArithmeticOverflow)?;
        add_locked_liability(&env, &project.token, yield_amount)?;
        assert_token_solvency(&env, &project.token)?;
        save_project(&env, project_id, &project);

        env.events().publish(
            (symbol_short!("yield"), symbol_short!("accrued")),
            (project_id, yield_amount),
        );
        Ok(())
    }

    pub fn set_milestone_revision_limit(
        env: Env,
        project_id: u64,
        milestone_index: u32,
        revision_limit: u32,
    ) -> Result<(), EscrowError> {
        let mut project = load_project(&env, project_id)?;
        project.client.require_auth();
        if project.state != ProjectState::Active {
            return Err(EscrowError::ProjectNotActive);
        }
        let mut milestone = project
            .milestones
            .get(milestone_index)
            .ok_or(EscrowError::MilestoneNotFound)?;
        if milestone.state != MilestoneState::Pending {
            return Err(EscrowError::MilestoneNotPending);
        }
        milestone.revisions_remaining = revision_limit;
        project.milestones.set(milestone_index, milestone);
        save_project(&env, project_id, &project);
        Ok(())
    }

    pub fn submit_milestone(
        env: Env,
        project_id: u64,
        milestone_index: u32,
        deliverable_hash: String,
    ) -> Result<(), EscrowError> {
        let mut project = load_project(&env, project_id)?;

        let freelancer = project
            .freelancer
            .clone()
            .ok_or(EscrowError::FreelancerNotAssigned)?;
        freelancer.require_auth();
        if project.state != ProjectState::Active {
            return Err(EscrowError::ProjectNotActive);
        }
        if deliverable_hash.len() == 0 {
            return Err(EscrowError::EmptyDeliverableHash);
        }

        if project.sequential_milestones && milestone_index > 0 {
            let previous = project
                .milestones
                .get(milestone_index - 1)
                .ok_or(EscrowError::MilestoneNotFound)?;
            if previous.state != MilestoneState::Approved {
                return Err(EscrowError::PreviousMilestoneNotApproved);
            }
        }

        let mut milestone = project
            .milestones
            .get(milestone_index)
            .ok_or(EscrowError::MilestoneNotFound)?;
        if milestone.state != MilestoneState::Pending
            && milestone.state != MilestoneState::InRevision
        {
            return Err(EscrowError::MilestoneNotPending);
        }

        milestone.state = MilestoneState::Submitted;
        milestone.submitted_at = env.ledger().timestamp();
        milestone.deliverable_hash = Some(deliverable_hash);
        project.milestones.set(milestone_index, milestone);

        save_project(&env, project_id, &project);

        env.events().publish(
            (symbol_short!("milestone"), symbol_short!("submitted")),
            (project_id, milestone_index, env.ledger().timestamp()),
        );
        Ok(())
    }

    pub fn request_revision(
        env: Env,
        project_id: u64,
        milestone_index: u32,
    ) -> Result<(), EscrowError> {
        let mut project = load_project(&env, project_id)?;

        project.client.require_auth();
        if project.state != ProjectState::Active {
            return Err(EscrowError::ProjectNotActive);
        }

        let mut milestone = project
            .milestones
            .get(milestone_index)
            .ok_or(EscrowError::MilestoneNotFound)?;
        if milestone.state != MilestoneState::Submitted {
            return Err(EscrowError::MilestoneNotSubmitted);
        }
        if milestone.revisions_remaining == 0 {
            return Err(EscrowError::NoRevisionsRemaining);
        }

        milestone.revisions_remaining = milestone
            .revisions_remaining
            .checked_sub(1)
            .ok_or(EscrowError::ArithmeticOverflow)?;
        milestone.state = MilestoneState::InRevision;
        milestone.submitted_at = 0; // Resets 7-day auto-release timelock
        project.milestones.set(milestone_index, milestone.clone());

        save_project(&env, project_id, &project);

        env.events().publish(
            (symbol_short!("milestone"), symbol_short!("revision")),
            (project_id, milestone_index, milestone.revisions_remaining),
        );
        Ok(())
    }

    pub fn approve_milestone(
        env: Env,
        project_id: u64,
        milestone_index: u32,
        _platform: Option<Address>,
    ) -> Result<(), EscrowError> {
        let mut project = load_project(&env, project_id)?;

        project.client.require_auth();
        if project.state != ProjectState::Active {
            return Err(EscrowError::ProjectNotActive);
        }

        let mut milestone = project
            .milestones
            .get(milestone_index)
            .ok_or(EscrowError::MilestoneNotFound)?;
        if milestone.state != MilestoneState::Submitted {
            return Err(EscrowError::MilestoneNotSubmitted);
        }

        milestone.state = MilestoneState::Approved;
        project.milestones.set(milestone_index, milestone.clone());

        // Invariant guard: update remaining escrowed funds
        if project.remaining_amount < milestone.amount {
            return Err(EscrowError::InsufficientEscrowBalance);
        }
        project.remaining_amount = project
            .remaining_amount
            .checked_sub(milestone.amount)
            .ok_or(EscrowError::InsufficientEscrowBalance)?;

        // Release milestone funds to freelancer
        let freelancer = project
            .freelancer
            .clone()
            .ok_or(EscrowError::FreelancerNotAssigned)?;
        let token_client = token::Client::new(&env, &project.token);
        token_client.transfer(
            &env.current_contract_address(),
            &freelancer,
            &milestone.amount,
        );
        let mut total_out = milestone.amount;

        // Check if all completed
        let mut all_completed = true;
        for m in project.milestones.iter() {
            if m.state != MilestoneState::Approved {
                all_completed = false;
                break;
            }
        }
        if all_completed {
            project.state = ProjectState::Completed;

            // Distribute accrued yield if yield is enabled
            if project.yield_enabled && project.accrued_yield > 0 {
                let (client_yield, platform_yield) = split_70_30(project.accrued_yield)?;

                if client_yield > 0 {
                    token_client.transfer(
                        &env.current_contract_address(),
                        &project.client,
                        &client_yield,
                    );
                }
                if platform_yield > 0 {
                    let platform_recipient = treasury_recipient(&env)?;
                    token_client.transfer(
                        &env.current_contract_address(),
                        &platform_recipient,
                        &platform_yield,
                    );
                }
                total_out = total_out
                    .checked_add(project.accrued_yield)
                    .ok_or(EscrowError::ArithmeticOverflow)?;
                project.accrued_yield = 0;
            }
        }

        sub_locked_liability(&env, &project.token, total_out)?;
        assert_token_solvency(&env, &project.token)?;

        save_project(&env, project_id, &project);

        env.events().publish(
            (symbol_short!("milestone"), symbol_short!("approved")),
            (project_id, milestone_index),
        );
        Ok(())
    }

    /// Automatically releases milestone escrow funds to the freelancer once the 7-day review timelock expires.
    /// Can be executed by the freelancer, a platform relayer, or any caller without requiring client authorization.
    pub fn auto_release_milestone(
        env: Env,
        project_id: u64,
        milestone_index: u32,
        _platform: Option<Address>,
    ) -> Result<(), EscrowError> {
        let mut project = load_project(&env, project_id)?;
        if project.state != ProjectState::Active {
            return Err(EscrowError::ProjectNotActive);
        }

        let mut milestone = project
            .milestones
            .get(milestone_index)
            .ok_or(EscrowError::MilestoneNotFound)?;
        if milestone.state != MilestoneState::Submitted {
            return Err(EscrowError::MilestoneNotSubmitted);
        }

        let now = env.ledger().timestamp();
        let auto_release_delay: u64 = 7 * 24 * 60 * 60; // 7 days in seconds (604,800s)
        let release_at = milestone
            .submitted_at
            .checked_add(auto_release_delay)
            .ok_or(EscrowError::ArithmeticOverflow)?;
        if now < release_at {
            return Err(EscrowError::TimelockNotExpired);
        }

        milestone.state = MilestoneState::Approved;
        project.milestones.set(milestone_index, milestone.clone());

        // Invariant guard: update remaining escrowed funds
        if project.remaining_amount < milestone.amount {
            return Err(EscrowError::InsufficientEscrowBalance);
        }
        project.remaining_amount = project
            .remaining_amount
            .checked_sub(milestone.amount)
            .ok_or(EscrowError::InsufficientEscrowBalance)?;

        // Release milestone funds directly to freelancer
        let freelancer = project
            .freelancer
            .clone()
            .ok_or(EscrowError::FreelancerNotAssigned)?;
        let token_client = token::Client::new(&env, &project.token);
        token_client.transfer(
            &env.current_contract_address(),
            &freelancer,
            &milestone.amount,
        );
        let mut total_out = milestone.amount;

        // Check if all milestones completed and handle final project settlement & yield
        let mut all_completed = true;
        for m in project.milestones.iter() {
            if m.state != MilestoneState::Approved {
                all_completed = false;
                break;
            }
        }
        if all_completed {
            project.state = ProjectState::Completed;

            if project.yield_enabled && project.accrued_yield > 0 {
                let (client_yield, platform_yield) = split_70_30(project.accrued_yield)?;

                if client_yield > 0 {
                    token_client.transfer(
                        &env.current_contract_address(),
                        &project.client,
                        &client_yield,
                    );
                }
                if platform_yield > 0 {
                    let platform_recipient = treasury_recipient(&env)?;
                    token_client.transfer(
                        &env.current_contract_address(),
                        &platform_recipient,
                        &platform_yield,
                    );
                }
                total_out = total_out
                    .checked_add(project.accrued_yield)
                    .ok_or(EscrowError::ArithmeticOverflow)?;
                project.accrued_yield = 0;
            }
        }

        sub_locked_liability(&env, &project.token, total_out)?;
        assert_token_solvency(&env, &project.token)?;

        save_project(&env, project_id, &project);

        env.events().publish(
            (symbol_short!("milestone"), symbol_short!("auto_rel")),
            (project_id, milestone_index),
        );
        Ok(())
    }

    pub fn raise_dispute(env: Env, caller: Address, project_id: u64) -> Result<(), EscrowError> {
        caller.require_auth();
        let mut project = load_project(&env, project_id)?;

        let is_client = caller == project.client;
        let is_freelancer = project.freelancer.as_ref().map_or(false, |f| *f == caller);
        if !(is_client || is_freelancer) {
            return Err(EscrowError::Unauthorized);
        }
        if project.state != ProjectState::Active {
            return Err(EscrowError::ProjectNotActive);
        }

        project.state = ProjectState::Disputed;
        project.dispute_raised_at = env.ledger().timestamp();
        save_project(&env, project_id, &project);

        env.events().publish(
            (symbol_short!("project"), symbol_short!("disputed")),
            (project_id, caller),
        );
        Ok(())
    }

    pub fn resolve_dispute(
        env: Env,
        project_id: u64,
        client_amount: i128,
        freelancer_amount: i128,
        platform: Option<Address>,
    ) -> Result<(), EscrowError> {
        let project = load_project(&env, project_id)?;

        if project.arbiters.len() > 1 {
            return Err(EscrowError::MultisigThresholdEnabled);
        }

        project.arbiter.require_auth();
        execute_dispute_settlement(
            &env,
            project_id,
            client_amount,
            freelancer_amount,
            platform,
        )
    }

    /// Multi-signature dispute resolution: requires authorization from 2 distinct approved arbiters
    pub fn resolve_dispute_multisig(
        env: Env,
        project_id: u64,
        arbiter1: Address,
        arbiter2: Address,
        client_amount: i128,
        freelancer_amount: i128,
        platform: Option<Address>,
    ) -> Result<(), EscrowError> {
        if arbiter1 == arbiter2 {
            return Err(EscrowError::ArbitersMustBeDistinct);
        }
        arbiter1.require_auth();
        arbiter2.require_auth();

        let project = load_project(&env, project_id)?;
        if !check_authorized_arbiter(&env, &project, &arbiter1) {
            return Err(EscrowError::ArbiterNotAuthorized);
        }
        if !check_authorized_arbiter(&env, &project, &arbiter2) {
            return Err(EscrowError::ArbiterNotAuthorized);
        }

        execute_dispute_settlement(
            &env,
            project_id,
            client_amount,
            freelancer_amount,
            platform,
        )
    }

    /// Asynchronous multi-arbiter voting: arbiters submit their vote on the settlement split.
    /// When 2 distinct arbiters vote for the exact same split, the dispute is automatically resolved.
    pub fn submit_dispute_ruling(
        env: Env,
        arbiter: Address,
        project_id: u64,
        client_amount: i128,
        freelancer_amount: i128,
        platform: Option<Address>,
    ) -> Result<bool, EscrowError> {
        arbiter.require_auth();

        let project = load_project(&env, project_id)?;
        if project.state != ProjectState::Disputed {
            return Err(EscrowError::ProjectNotDisputed);
        }
        if !check_authorized_arbiter(&env, &project, &arbiter) {
            return Err(EscrowError::ArbiterNotAuthorized);
        }

        // Reject invalid or under-allocated rulings before storing the first vote.
        validate_dispute_resolution(&project, client_amount, freelancer_amount)?;

        let existing_proposal_opt: Option<DisputeRulingProposal> = env
            .storage()
            .persistent()
            .get(&DataKey::DisputeProposal(project_id));

        if let Some(mut proposal) = existing_proposal_opt {
            if proposal.client_amount == client_amount
                && proposal.freelancer_amount == freelancer_amount
            {
                for voter in proposal.votes.iter() {
                    if voter == arbiter {
                        return Err(EscrowError::AlreadyVoted);
                    }
                }
                proposal.votes.push_back(arbiter);

                if proposal.votes.len() >= 2 {
                    execute_dispute_settlement(
                        &env,
                        project_id,
                        client_amount,
                        freelancer_amount,
                        platform,
                    )?;
                    return Ok(true);
                } else {
                    let key = DataKey::DisputeProposal(project_id);
                    env.storage().persistent().set(&key, &proposal);
                    extend_proposal_ttl(&env, &key);
                    return Ok(false);
                }
            } else {
                let mut votes = Vec::new(&env);
                votes.push_back(arbiter);
                let new_proposal = DisputeRulingProposal {
                    client_amount,
                    freelancer_amount,
                    votes,
                };
                let key = DataKey::DisputeProposal(project_id);
                env.storage().persistent().set(&key, &new_proposal);
                extend_proposal_ttl(&env, &key);
                return Ok(false);
            }
        } else {
            let mut votes = Vec::new(&env);
            votes.push_back(arbiter);
            let new_proposal = DisputeRulingProposal {
                client_amount,
                freelancer_amount,
                votes,
            };
            let key = DataKey::DisputeProposal(project_id);
            env.storage().persistent().set(&key, &new_proposal);
            extend_proposal_ttl(&env, &key);
            return Ok(false);
        }
    }

    pub fn get_dispute_proposal(env: Env, project_id: u64) -> Option<DisputeRulingProposal> {
        env.storage()
            .persistent()
            .get(&DataKey::DisputeProposal(project_id))
    }

    /// 14-day inactivity timeout: if arbiters fail to rule within 14 days of raise_dispute,
    /// allows any party (client, freelancer, or relayer) to resolve the dispute by safely refunding
    /// 50/50 or defaulting to a 100% client refund.
    pub fn resolve_dispute_timeout(
        env: Env,
        project_id: u64,
        split_50_50: bool,
        platform: Option<Address>,
    ) -> Result<(), EscrowError> {
        let project = load_project(&env, project_id)?;
        if project.state != ProjectState::Disputed {
            return Err(EscrowError::ProjectNotDisputed);
        }
        if project.dispute_raised_at == 0 {
            return Err(EscrowError::DisputeTimestampNotSet);
        }

        let now = env.ledger().timestamp();
        let timeout_delay: u64 = 14 * 24 * 60 * 60; // 14 days in seconds (1,209,600s)
        let timeout_at = project
            .dispute_raised_at
            .checked_add(timeout_delay)
            .ok_or(EscrowError::ArithmeticOverflow)?;
        if now < timeout_at {
            return Err(EscrowError::DisputeTimeoutNotElapsed);
        }

        let (client_amount, freelancer_amount) = if split_50_50 {
            let client_share = project.remaining_amount / 2;
            let freelancer_share = project
                .remaining_amount
                .checked_sub(client_share)
                .ok_or(EscrowError::ArithmeticOverflow)?;
            (client_share, freelancer_share)
        } else {
            (project.remaining_amount, 0)
        };

        execute_dispute_settlement(
            &env,
            project_id,
            client_amount,
            freelancer_amount,
            platform,
        )?;

        env.events().publish(
            (symbol_short!("dispute"), symbol_short!("timeout")),
            (project_id, client_amount, freelancer_amount),
        );
        Ok(())
    }
}

// -------------------------------------------------------------------------
// Storage / TTL helpers
// -------------------------------------------------------------------------

fn extend_instance_ttl(env: &Env) {
    env.storage()
        .instance()
        .extend_ttl(INSTANCE_LIFETIME_THRESHOLD, INSTANCE_BUMP_AMOUNT);
}

fn extend_project_ttl_internal(env: &Env, project_id: u64) {
    env.storage().persistent().extend_ttl(
        &DataKey::Project(project_id),
        PROJECT_LIFETIME_THRESHOLD,
        PROJECT_BUMP_AMOUNT,
    );
}

fn extend_proposal_ttl(env: &Env, key: &DataKey) {
    env.storage()
        .persistent()
        .extend_ttl(key, PROJECT_LIFETIME_THRESHOLD, PROJECT_BUMP_AMOUNT);
}

fn load_project(env: &Env, project_id: u64) -> Result<Project, EscrowError> {
    env.storage()
        .persistent()
        .get(&DataKey::Project(project_id))
        .ok_or(EscrowError::ProjectNotFound)
}

fn save_project(env: &Env, project_id: u64, project: &Project) {
    env.storage()
        .persistent()
        .set(&DataKey::Project(project_id), project);
    extend_project_ttl_internal(env, project_id);
    extend_instance_ttl(env);
}

fn require_admin(env: &Env) -> Result<Address, EscrowError> {
    env.storage()
        .instance()
        .get(&DataKey::Admin)
        .ok_or(EscrowError::AdminNotSet)
}

// -------------------------------------------------------------------------
// Business helpers
// -------------------------------------------------------------------------

fn check_authorized_arbiter(env: &Env, project: &Project, arbiter: &Address) -> bool {
    if project.arbiter == *arbiter {
        return true;
    }
    for a in project.arbiters.iter() {
        if a == *arbiter {
            return true;
        }
    }
    // The global pool is only a fallback for projects that explicitly opt in.
    if project.use_global_arbiter_pool {
        if let Some(approved) = env
            .storage()
            .instance()
            .get::<DataKey, Vec<Address>>(&DataKey::ApprovedArbiters)
        {
            for a in approved.iter() {
                if a == *arbiter {
                    return true;
                }
            }
        }
    }
    false
}

fn treasury_recipient(env: &Env) -> Result<Address, EscrowError> {
    env.storage()
        .instance()
        .get(&DataKey::Treasury)
        .or_else(|| env.storage().instance().get(&DataKey::Admin))
        .ok_or(EscrowError::TreasuryNotConfigured)
}

fn validate_dispute_resolution(
    project: &Project,
    client_amount: i128,
    freelancer_amount: i128,
) -> Result<(), EscrowError> {
    if client_amount < 0 || freelancer_amount < 0 {
        return Err(EscrowError::InvalidResolutionAmount);
    }
    let total_resolution = client_amount
        .checked_add(freelancer_amount)
        .ok_or(EscrowError::ArithmeticOverflow)?;
    if total_resolution > project.remaining_amount {
        return Err(EscrowError::ResolutionExceedsBalance);
    }
    if total_resolution < project.remaining_amount {
        return Err(EscrowError::ResolutionMustMatchRemaining);
    }
    Ok(())
}

fn validate_cancellation_split(
    project: &Project,
    client_refund: i128,
    freelancer_payout: i128,
) -> Result<(), EscrowError> {
    if client_refund < 0 || freelancer_payout < 0 {
        return Err(EscrowError::InvalidCancellationSplit);
    }
    let total = client_refund
        .checked_add(freelancer_payout)
        .ok_or(EscrowError::ArithmeticOverflow)?;
    if total != project.remaining_amount {
        return Err(EscrowError::InvalidCancellationSplit);
    }
    Ok(())
}

fn execute_mutual_cancellation(
    env: &Env,
    project: &mut Project,
    project_id: u64,
    client_refund: i128,
    freelancer_payout: i128,
    freelancer: &Address,
) -> Result<(), EscrowError> {
    let token_client = token::Client::new(env, &project.token);
    let mut total_out: i128 = 0;

    if client_refund > 0 {
        token_client.transfer(
            &env.current_contract_address(),
            &project.client,
            &client_refund,
        );
        total_out = total_out
            .checked_add(client_refund)
            .ok_or(EscrowError::ArithmeticOverflow)?;
    }
    if freelancer_payout > 0 {
        token_client.transfer(
            &env.current_contract_address(),
            freelancer,
            &freelancer_payout,
        );
        total_out = total_out
            .checked_add(freelancer_payout)
            .ok_or(EscrowError::ArithmeticOverflow)?;
    }

    // Settle accrued yield fairly: 70% client, 30% platform treasury.
    if project.yield_enabled && project.accrued_yield > 0 {
        let (client_yield, platform_yield) = split_70_30(project.accrued_yield)?;
        if client_yield > 0 {
            token_client.transfer(
                &env.current_contract_address(),
                &project.client,
                &client_yield,
            );
        }
        if platform_yield > 0 {
            let platform_recipient = treasury_recipient(env)?;
            token_client.transfer(
                &env.current_contract_address(),
                &platform_recipient,
                &platform_yield,
            );
        }
        total_out = total_out
            .checked_add(project.accrued_yield)
            .ok_or(EscrowError::ArithmeticOverflow)?;
        project.accrued_yield = 0;
    }

    project.remaining_amount = 0;
    project.state = ProjectState::Cancelled;

    sub_locked_liability(env, &project.token, total_out)?;
    assert_token_solvency(env, &project.token)?;

    env.storage()
        .persistent()
        .remove(&DataKey::CancellationProposal(project_id));
    save_project(env, project_id, project);

    env.events().publish(
        (symbol_short!("project"), symbol_short!("mut_canc")),
        (project_id, client_refund, freelancer_payout),
    );
    Ok(())
}

fn execute_dispute_settlement(
    env: &Env,
    project_id: u64,
    client_amount: i128,
    freelancer_amount: i128,
    _platform: Option<Address>,
) -> Result<(), EscrowError> {
    let mut project = load_project(env, project_id)?;
    if project.state != ProjectState::Disputed {
        return Err(EscrowError::ProjectNotDisputed);
    }

    // Exact conservation: the ruling must allocate every remaining token so no funds
    // can ever be stranded after the project transitions to Completed.
    validate_dispute_resolution(&project, client_amount, freelancer_amount)?;

    let total_resolution = client_amount
        .checked_add(freelancer_amount)
        .ok_or(EscrowError::ArithmeticOverflow)?;

    project.remaining_amount = project
        .remaining_amount
        .checked_sub(total_resolution)
        .ok_or(EscrowError::InsufficientEscrowBalance)?;

    let token_client = token::Client::new(env, &project.token);

    if client_amount > 0 {
        token_client.transfer(
            &env.current_contract_address(),
            &project.client,
            &client_amount,
        );
    }
    if freelancer_amount > 0 {
        let freelancer = project
            .freelancer
            .clone()
            .ok_or(EscrowError::FreelancerNotAssigned)?;
        token_client.transfer(
            &env.current_contract_address(),
            &freelancer,
            &freelancer_amount,
        );
    }

    let mut total_out = total_resolution;
    // If yield was enabled, distribute yield shares (70% client, 30% platform) upon dispute resolution
    if project.yield_enabled && project.accrued_yield > 0 {
        let (client_yield, platform_yield) = split_70_30(project.accrued_yield)?;

        if client_yield > 0 {
            token_client.transfer(
                &env.current_contract_address(),
                &project.client,
                &client_yield,
            );
        }
        if platform_yield > 0 {
            let platform_recipient = treasury_recipient(env)?;
            token_client.transfer(
                &env.current_contract_address(),
                &platform_recipient,
                &platform_yield,
            );
        }
        total_out = total_out
            .checked_add(project.accrued_yield)
            .ok_or(EscrowError::ArithmeticOverflow)?;
        project.accrued_yield = 0;
    }

    sub_locked_liability(env, &project.token, total_out)?;
    assert_token_solvency(env, &project.token)?;

    project.state = ProjectState::Completed;
    save_project(env, project_id, &project);

    // Remove any pending proposal
    env.storage()
        .persistent()
        .remove(&DataKey::DisputeProposal(project_id));

    env.events().publish(
        (symbol_short!("project"), symbol_short!("resolved")),
        (project_id, client_amount, freelancer_amount),
    );
    Ok(())
}

/// Computes an overflow-safe 70/30 integer split for any non-negative i128 amount up to i128::MAX.
pub(crate) fn split_70_30(amount: i128) -> Result<(i128, i128), EscrowError> {
    if amount < 0 {
        return Err(EscrowError::ArithmeticOverflow);
    }
    let whole = (amount / 100)
        .checked_mul(70)
        .ok_or(EscrowError::ArithmeticOverflow)?;
    let rem = ((amount % 100)
        .checked_mul(70)
        .ok_or(EscrowError::ArithmeticOverflow)?)
        / 100;
    let share_70 = whole
        .checked_add(rem)
        .ok_or(EscrowError::ArithmeticOverflow)?;
    let share_30 = amount
        .checked_sub(share_70)
        .ok_or(EscrowError::ArithmeticOverflow)?;
    Ok((share_70, share_30))
}

fn get_locked_liability(env: &Env, token: &Address) -> i128 {
    env.storage()
        .persistent()
        .get(&DataKey::LockedLiability(token.clone()))
        .unwrap_or(0)
}

fn add_locked_liability(env: &Env, token: &Address, amount: i128) -> Result<(), EscrowError> {
    if amount < 0 {
        return Err(EscrowError::ArithmeticOverflow);
    }
    let current = get_locked_liability(env, token);
    let updated = current
        .checked_add(amount)
        .ok_or(EscrowError::ArithmeticOverflow)?;
    env.storage()
        .persistent()
        .set(&DataKey::LockedLiability(token.clone()), &updated);
    Ok(())
}

fn sub_locked_liability(env: &Env, token: &Address, amount: i128) -> Result<(), EscrowError> {
    if amount < 0 {
        return Err(EscrowError::ArithmeticOverflow);
    }
    let current = get_locked_liability(env, token);
    let updated = current
        .checked_sub(amount)
        .ok_or(EscrowError::ArithmeticOverflow)?;
    env.storage()
        .persistent()
        .set(&DataKey::LockedLiability(token.clone()), &updated);
    Ok(())
}

fn assert_token_solvency(env: &Env, token: &Address) -> Result<(), EscrowError> {
    let token_client = token::Client::new(env, token);
    let contract_balance = token_client.balance(&env.current_contract_address());
    let total_liability = get_locked_liability(env, token);
    if contract_balance < total_liability {
        return Err(EscrowError::InsufficientBalance);
    }
    Ok(())
}
