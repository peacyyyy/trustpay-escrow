/**
 * Soroban Contract Error Decoder & Diagnostic Engine
 * Maps raw Soroban RPC error codes, host errors, and Freighter wallet panics into user-friendly diagnostic guidance.
 */

/**
 * Contract error codes mirrored 1:1 from EscrowError (contracts/trustpay-escrow/src/lib.rs).
 * Keep both files in sync when adding or renumbering variants.
 */
export enum ContractErrorCode {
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

export interface ErrorDefinition {
  code: number | string;
  name: string;
  title: string;
  message: string;
  suggestedFix: string;
  category: 'auth' | 'milestone' | 'state' | 'balance' | 'wallet' | 'rpc' | 'unknown';
}

export interface DecodedSorobanError {
  rawError: string;
  code: number | string;
  name: string;
  title: string;
  message: string;
  suggestedFix: string;
  category: 'auth' | 'milestone' | 'state' | 'balance' | 'wallet' | 'rpc' | 'unknown';
  technicalDetails?: string;
  timestamp: string;
}

export const KNOWN_CONTRACT_ERRORS: Record<number, ErrorDefinition> = {
  [ContractErrorCode.AlreadyInitialized]: {
    code: 1,
    name: 'AlreadyInitialized',
    title: 'Contract Already Initialized',
    message: 'The escrow contract has already been initialized.',
    suggestedFix: 'Use the existing admin account or redeploy a fresh escrow contract instance.',
    category: 'state',
  },
  [ContractErrorCode.ProjectNotFound]: {
    code: 2,
    name: 'ProjectNotFound',
    title: 'Project Not Found',
    message: 'No escrow project exists with the specified on-chain project ID.',
    suggestedFix: 'Refresh the project list and verify the on-chain project ID before retrying.',
    category: 'state',
  },
  [ContractErrorCode.ProjectNotActive]: {
    code: 3,
    name: 'ProjectNotActive',
    title: 'Project Inactive',
    message: 'The escrow contract is not currently active (it may be completed, disputed, or cancelled).',
    suggestedFix: 'Refresh your dashboard to inspect the current on-chain status of this project.',
    category: 'state',
  },
  [ContractErrorCode.ProjectNotDisputed]: {
    code: 4,
    name: 'ProjectNotDisputed',
    title: 'Project Not in Dispute',
    message: 'Arbiter resolution can only be executed on escrows that are in an active dispute state.',
    suggestedFix: 'If consensus cannot be reached, the client or freelancer must first raise a dispute.',
    category: 'state',
  },
  [ContractErrorCode.MilestoneNotFound]: {
    code: 5,
    name: 'MilestoneNotFound',
    title: 'Milestone Not Found',
    message: 'The specified milestone index does not exist in this project.',
    suggestedFix: 'Select a valid milestone from the project details page.',
    category: 'milestone',
  },
  [ContractErrorCode.MilestoneNotPending]: {
    code: 6,
    name: 'MilestoneNotPending',
    title: 'Milestone Not Pending',
    message: 'This milestone cannot be submitted because it is already submitted, under review, or already approved.',
    suggestedFix: 'Review the current milestone status in your dashboard. If already submitted, await client review.',
    category: 'milestone',
  },
  [ContractErrorCode.MilestoneNotSubmitted]: {
    code: 7,
    name: 'MilestoneNotSubmitted',
    title: 'Milestone Not Submitted',
    message: 'Milestone is already approved or has not been submitted by the freelancer yet.',
    suggestedFix: 'The freelancer must submit their deliverable proofs before the client can release funds for this milestone.',
    category: 'milestone',
  },
  [ContractErrorCode.InvalidMilestoneState]: {
    code: 8,
    name: 'InvalidMilestoneState',
    title: 'Invalid Milestone State',
    message: 'The milestone is not in a state that allows this operation.',
    suggestedFix: 'Refresh the project and check the current milestone state before retrying.',
    category: 'milestone',
  },
  [ContractErrorCode.InvalidMilestoneAmount]: {
    code: 9,
    name: 'InvalidMilestoneAmount',
    title: 'Invalid Milestone Amount',
    message: 'Every milestone amount must be greater than zero.',
    suggestedFix: 'Enter a positive amount for each milestone before creating the project.',
    category: 'balance',
  },
  [ContractErrorCode.InvalidTotalAmount]: {
    code: 10,
    name: 'InvalidTotalAmount',
    title: 'Invalid Project Total',
    message: 'The project must have a positive total escrow amount.',
    suggestedFix: 'Add at least one milestone with a positive amount.',
    category: 'balance',
  },
  [ContractErrorCode.InsufficientEscrowBalance]: {
    code: 11,
    name: 'InsufficientEscrowBalance',
    title: 'Insufficient Escrow Balance',
    message: 'The project remaining escrow balance is lower than the requested payout.',
    suggestedFix: 'Verify the milestone amount against the remaining escrowed funds.',
    category: 'balance',
  },
  [ContractErrorCode.InsufficientBalance]: {
    code: 12,
    name: 'InsufficientBalance',
    title: 'Insufficient Token Balance',
    message: 'Your wallet has insufficient token balance or trustline limit to complete this escrow operation.',
    suggestedFix: 'Ensure your Stellar wallet has enough tokens (USDC/EURC/PYUSD/XLM) and minimum reserve balance to cover network fees.',
    category: 'balance',
  },
  [ContractErrorCode.Unauthorized]: {
    code: 13,
    name: 'Unauthorized',
    title: 'Authorization Failed',
    message: 'The caller is not authorized to execute this escrow contract action.',
    suggestedFix: 'Switch your Freighter wallet to the authorized client, freelancer, or arbiter account for this project.',
    category: 'auth',
  },
  [ContractErrorCode.AdminNotSet]: {
    code: 14,
    name: 'AdminNotSet',
    title: 'Contract Admin Not Set',
    message: 'The escrow contract has not been initialized with an admin account.',
    suggestedFix: 'Initialize the contract before calling admin-only functions.',
    category: 'auth',
  },
  [ContractErrorCode.OracleNotAuthorized]: {
    code: 15,
    name: 'OracleNotAuthorized',
    title: 'Oracle Authorization Required',
    message: 'Only the configured yield oracle or admin can accrue yield.',
    suggestedFix: 'Call this function from the configured oracle address.',
    category: 'auth',
  },
  [ContractErrorCode.InvalidArbiterPanel]: {
    code: 16,
    name: 'InvalidArbiterPanel',
    title: 'Invalid Arbiter Panel',
    message: 'A multisig arbiter panel must contain at least two arbiters.',
    suggestedFix: 'Provide at least two distinct arbiter addresses.',
    category: 'state',
  },
  [ContractErrorCode.ArbitersMustBeDistinct]: {
    code: 17,
    name: 'ArbitersMustBeDistinct',
    title: 'Duplicate Arbiters',
    message: 'The two arbiters signing a multisig resolution must be distinct.',
    suggestedFix: 'Use two different arbiters from the project panel.',
    category: 'auth',
  },
  [ContractErrorCode.ArbiterNotAuthorized]: {
    code: 18,
    name: 'ArbiterNotAuthorized',
    title: 'Arbiter Signature Required',
    message: 'The caller is not an authorized arbiter for this project.',
    suggestedFix: 'Connect with an arbiter Stellar address designated for this project or its opted-in global pool.',
    category: 'auth',
  },
  [ContractErrorCode.MultisigThresholdEnabled]: {
    code: 19,
    name: 'MultisigThresholdEnabled',
    title: 'Multisig Resolution Required',
    message: 'This project uses a multisig arbiter panel and cannot be resolved by a single arbiter.',
    suggestedFix: 'Use resolve_dispute_multisig or submit_dispute_ruling with two arbiters.',
    category: 'auth',
  },
  [ContractErrorCode.FreelancerNotAssigned]: {
    code: 20,
    name: 'FreelancerNotAssigned',
    title: 'Freelancer Not Assigned',
    message: 'No freelancer has been assigned to this project yet.',
    suggestedFix: 'Assign a winning freelancer before submitting milestones or settling a dispute.',
    category: 'state',
  },
  [ContractErrorCode.FreelancerAlreadyAssigned]: {
    code: 21,
    name: 'FreelancerAlreadyAssigned',
    title: 'Freelancer Already Assigned',
    message: 'A freelancer is already bound to this project.',
    suggestedFix: 'Refresh the project to view the assigned freelancer.',
    category: 'state',
  },
  [ContractErrorCode.CannotCancelAssigned]: {
    code: 22,
    name: 'CannotCancelAssigned',
    title: 'Cannot Cancel Assigned Project',
    message: 'An unassigned cancellation is not allowed once a freelancer is assigned.',
    suggestedFix: 'Use mutual cancellation with the freelancer or raise a dispute.',
    category: 'state',
  },
  [ContractErrorCode.EmptyDeliverableHash]: {
    code: 23,
    name: 'EmptyDeliverableHash',
    title: 'Deliverable Hash Required',
    message: 'The deliverable hash cannot be empty.',
    suggestedFix: 'Provide a non-empty IPFS or content hash before submitting the milestone.',
    category: 'milestone',
  },
  [ContractErrorCode.NoRevisionsRemaining]: {
    code: 24,
    name: 'NoRevisionsRemaining',
    title: 'No Revisions Remaining',
    message: 'This milestone has no remaining revision cycles.',
    suggestedFix: 'Approve the milestone or use dispute resolution if more work is required.',
    category: 'milestone',
  },
  [ContractErrorCode.PreviousMilestoneNotApproved]: {
    code: 25,
    name: 'PreviousMilestoneNotApproved',
    title: 'Previous Milestone Not Approved',
    message: 'Sequential mode requires the previous milestone to be approved first.',
    suggestedFix: 'Wait for the client to approve the previous milestone before submitting this one.',
    category: 'milestone',
  },
  [ContractErrorCode.TimelockNotExpired]: {
    code: 26,
    name: 'TimelockNotExpired',
    title: 'Review Timelock Active',
    message: 'The 7-day review timelock has not expired yet.',
    suggestedFix: 'Wait until the review period finishes before auto-releasing the milestone.',
    category: 'state',
  },
  [ContractErrorCode.DeadlineNotSet]: {
    code: 27,
    name: 'DeadlineNotSet',
    title: 'Project Deadline Not Set',
    message: 'This project has no on-chain deadline configured.',
    suggestedFix: 'Set a project deadline before claiming expired funds.',
    category: 'state',
  },
  [ContractErrorCode.DeadlineMustBeFuture]: {
    code: 28,
    name: 'DeadlineMustBeFuture',
    title: 'Deadline Must Be in the Future',
    message: 'The project deadline must be later than the current ledger timestamp.',
    suggestedFix: 'Choose a future date for the project deadline.',
    category: 'state',
  },
  [ContractErrorCode.DeadlineMustBeLater]: {
    code: 29,
    name: 'DeadlineMustBeLater',
    title: 'Deadline Must Move Forward',
    message: 'The new deadline must be later than the current deadline.',
    suggestedFix: 'Pick a deadline later than the existing one.',
    category: 'state',
  },
  [ContractErrorCode.GracePeriodNotElapsed]: {
    code: 30,
    name: 'GracePeriodNotElapsed',
    title: 'Grace Period Not Elapsed',
    message: 'The 7-day grace period after the project deadline has not passed yet.',
    suggestedFix: 'Wait until deadline plus 7 days before claiming expired pending funds.',
    category: 'state',
  },
  [ContractErrorCode.MilestoneSubmittedForReview]: {
    code: 31,
    name: 'MilestoneSubmittedForReview',
    title: 'Milestone Under Review',
    message: 'A milestone is currently submitted for client review, so expired funds cannot be claimed.',
    suggestedFix: 'Wait for the milestone to be approved, revised, or auto-released first.',
    category: 'milestone',
  },
  [ContractErrorCode.NoPendingFunds]: {
    code: 32,
    name: 'NoPendingFunds',
    title: 'No Pending Funds',
    message: 'There are no pending or in-revision milestone funds available to refund.',
    suggestedFix: 'Refresh the project to review current milestone states.',
    category: 'balance',
  },
  [ContractErrorCode.YieldNotEnabled]: {
    code: 33,
    name: 'YieldNotEnabled',
    title: 'Blend Yield Strategy Disabled',
    message: 'Blend Protocol yield generation is not enabled for this project.',
    suggestedFix: 'Yield can only be accrued and split for escrows configured with the 70/30 yield strategy during creation.',
    category: 'state',
  },
  [ContractErrorCode.InvalidYieldAmount]: {
    code: 34,
    name: 'InvalidYieldAmount',
    title: 'Invalid Yield Amount',
    message: 'The yield amount must be greater than zero.',
    suggestedFix: 'Provide a positive yield amount.',
    category: 'balance',
  },
  [ContractErrorCode.InvalidResolutionAmount]: {
    code: 35,
    name: 'InvalidResolutionAmount',
    title: 'Invalid Dispute Amount',
    message: 'Dispute resolution amounts cannot be negative.',
    suggestedFix: 'Enter non-negative client and freelancer amounts.',
    category: 'state',
  },
  [ContractErrorCode.ResolutionExceedsBalance]: {
    code: 36,
    name: 'ResolutionExceedsBalance',
    title: 'Resolution Exceeds Escrow Balance',
    message: 'The dispute settlement exceeds the project remaining escrow balance.',
    suggestedFix: 'Reduce the combined payout so it does not exceed remaining_amount.',
    category: 'balance',
  },
  [ContractErrorCode.ResolutionMustMatchRemaining]: {
    code: 37,
    name: 'ResolutionMustMatchRemaining',
    title: 'Resolution Must Match Remaining Balance',
    message: 'The dispute ruling must allocate exactly the full remaining escrow balance.',
    suggestedFix: 'Set client_amount + freelancer_amount equal to remaining_amount.',
    category: 'balance',
  },
  [ContractErrorCode.DisputeTimeoutNotElapsed]: {
    code: 38,
    name: 'DisputeTimeoutNotElapsed',
    title: 'Dispute Timeout Not Reached',
    message: 'The 14-day arbiter inactivity window has not elapsed yet.',
    suggestedFix: 'Wait 14 days after raising the dispute before using the timeout resolution.',
    category: 'state',
  },
  [ContractErrorCode.DisputeTimestampNotSet]: {
    code: 39,
    name: 'DisputeTimestampNotSet',
    title: 'Dispute Timestamp Missing',
    message: 'The dispute has no recorded raise timestamp.',
    suggestedFix: 'Raise the dispute again before using timeout resolution.',
    category: 'state',
  },
  [ContractErrorCode.ApprovedArbitersEmpty]: {
    code: 40,
    name: 'ApprovedArbitersEmpty',
    title: 'Approved Arbiters List Empty',
    message: 'The approved arbiters list cannot be empty.',
    suggestedFix: 'Provide at least one approved arbiter address.',
    category: 'auth',
  },
  [ContractErrorCode.ArithmeticOverflow]: {
    code: 41,
    name: 'ArithmeticOverflow',
    title: 'Arithmetic Overflow',
    message: 'A token amount or timestamp calculation overflowed.',
    suggestedFix: 'Use smaller amounts or a valid timestamp and retry.',
    category: 'state',
  },
  [ContractErrorCode.TreasuryNotConfigured]: {
    code: 42,
    name: 'TreasuryNotConfigured',
    title: 'Treasury Not Configured',
    message: 'No treasury or admin address is configured to receive platform yield.',
    suggestedFix: 'Initialize the contract or set a treasury address.',
    category: 'auth',
  },
  [ContractErrorCode.InvalidCancellationSplit]: {
    code: 43,
    name: 'InvalidCancellationSplit',
    title: 'Invalid Cancellation Split',
    message: 'client_refund + freelancer_payout must equal the project remaining_amount.',
    suggestedFix: 'Adjust the split so the two payouts sum exactly to remaining_amount.',
    category: 'state',
  },
  [ContractErrorCode.CancellationProposalNotFound]: {
    code: 44,
    name: 'CancellationProposalNotFound',
    title: 'Cancellation Proposal Not Found',
    message: 'There is no pending mutual cancellation proposal for this project.',
    suggestedFix: 'Ask the counterparty to propose mutual cancellation again.',
    category: 'state',
  },
  [ContractErrorCode.CancellationNotProposedByCaller]: {
    code: 45,
    name: 'CancellationNotProposedByCaller',
    title: 'Only Proposer Can Revoke',
    message: 'Only the party that proposed the cancellation can revoke it.',
    suggestedFix: 'Switch to the account that created the cancellation proposal.',
    category: 'auth',
  },
  [ContractErrorCode.CancellationSelfAccept]: {
    code: 46,
    name: 'CancellationSelfAccept',
    title: 'Cannot Self-Accept Cancellation',
    message: 'The proposer cannot accept their own cancellation proposal.',
    suggestedFix: 'Ask the counterparty to accept the proposal.',
    category: 'auth',
  },
  [ContractErrorCode.CancellationCounterpartyUnauthorized]: {
    code: 47,
    name: 'CancellationCounterpartyUnauthorized',
    title: 'Counterparty Authorization Required',
    message: 'Only the other party to the project can accept this cancellation proposal.',
    suggestedFix: 'Switch to the client or freelancer account that did not propose the cancellation.',
    category: 'auth',
  },
  [ContractErrorCode.NoFundsToRefund]: {
    code: 48,
    name: 'NoFundsToRefund',
    title: 'No Funds to Refund',
    message: 'There are no escrowed funds available to refund for this project.',
    suggestedFix: 'Refresh the project to check its remaining balance.',
    category: 'balance',
  },
  [ContractErrorCode.AlreadyVoted]: {
    code: 49,
    name: 'AlreadyVoted',
    title: 'Arbiter Already Voted',
    message: 'This arbiter has already voted on the current dispute ruling.',
    suggestedFix: 'Wait for a different arbiter to submit their vote.',
    category: 'auth',
  },
};

/**
 * Extracts a numeric Soroban contract error code from various string patterns.
 * e.g., "HostError: Error(Contract, #2)", "Error(Contract, #3)", "ContractError(1)"
 */
export function extractContractErrorCode(errorStr: string): number | null {
  if (!errorStr) return null;

  // Pattern 1: Error(Contract, #X) or Error(Contract, #123)
  const contractHashMatch = errorStr.match(/Error\(Contract,\s*#(\d+)\)/i);
  if (contractHashMatch && contractHashMatch[1]) {
    return parseInt(contractHashMatch[1], 10);
  }

  // Pattern 2: Error(Contract, X)
  const contractMatch = errorStr.match(/Error\(Contract,\s*(\d+)\)/i);
  if (contractMatch && contractMatch[1]) {
    return parseInt(contractMatch[1], 10);
  }

  // Pattern 3: ContractError(X) or contract_error: X
  const contractErrorMatch = errorStr.match(/contract[_\s]?error[^\d]*(\d+)/i);
  if (contractErrorMatch && contractErrorMatch[1]) {
    return parseInt(contractErrorMatch[1], 10);
  }

  // Pattern 4: Contract panic with code '#X'
  const hashNumberMatch = errorStr.match(/#(\d+)\b/);
  if (hashNumberMatch && hashNumberMatch[1]) {
    return parseInt(hashNumberMatch[1], 10);
  }

  return null;
}

/**
 * Parses and decodes any Soroban RPC, Freighter, or contract error into a structured diagnostic object.
 */
export function decodeSorobanError(raw: any): DecodedSorobanError {
  const timestamp = new Date().toISOString();
  const rawString =
    typeof raw === 'string'
      ? raw
      : raw?.message || raw?.error || JSON.stringify(raw) || 'Unknown error occurred';

  // 1. Check for specific contract code pattern (#1..#10)
  const numericCode = extractContractErrorCode(rawString);
  if (numericCode !== null && KNOWN_CONTRACT_ERRORS[numericCode]) {
    const known = KNOWN_CONTRACT_ERRORS[numericCode];
    return {
      rawError: rawString,
      code: known.code,
      name: known.name,
      title: known.title,
      message: known.message,
      suggestedFix: known.suggestedFix,
      category: known.category,
      technicalDetails: `Contract Panic Code #${numericCode} [${known.name}]`,
      timestamp,
    };
  }

  // 2. Check for string assertion messages in Soroban smart contracts
  const lower = rawString.toLowerCase();

  if (lower.includes('milestone not submitted') || lower.includes('already approved')) {
    const err = KNOWN_CONTRACT_ERRORS[ContractErrorCode.MilestoneNotSubmitted];
    return {
      rawError: rawString,
      code: err.code,
      name: err.name,
      title: err.title,
      message: err.message,
      suggestedFix: err.suggestedFix,
      category: err.category,
      technicalDetails: rawString,
      timestamp,
    };
  }

  if (lower.includes('milestone not pending') || lower.includes('already submitted')) {
    const err = KNOWN_CONTRACT_ERRORS[ContractErrorCode.MilestoneNotPending];
    return {
      rawError: rawString,
      code: err.code,
      name: err.name,
      title: err.title,
      message: err.message,
      suggestedFix: err.suggestedFix,
      category: err.category,
      technicalDetails: rawString,
      timestamp,
    };
  }

  if (lower.includes('project is not active') || lower.includes('project not active')) {
    const err = KNOWN_CONTRACT_ERRORS[ContractErrorCode.ProjectNotActive];
    return {
      rawError: rawString,
      code: err.code,
      name: err.name,
      title: err.title,
      message: err.message,
      suggestedFix: err.suggestedFix,
      category: err.category,
      technicalDetails: rawString,
      timestamp,
    };
  }

  if (lower.includes('project is not disputed')) {
    const err = KNOWN_CONTRACT_ERRORS[ContractErrorCode.ProjectNotDisputed];
    return {
      rawError: rawString,
      code: err.code,
      name: err.name,
      title: err.title,
      message: err.message,
      suggestedFix: err.suggestedFix,
      category: err.category,
      technicalDetails: rawString,
      timestamp,
    };
  }

  if (lower.includes('not authorized') || lower.includes('require_auth')) {
    const err = KNOWN_CONTRACT_ERRORS[ContractErrorCode.Unauthorized];
    return {
      rawError: rawString,
      code: err.code,
      name: err.name,
      title: err.title,
      message: err.message,
      suggestedFix: err.suggestedFix,
      category: err.category,
      technicalDetails: rawString,
      timestamp,
    };
  }

  if (lower.includes('insufficient balance') || lower.includes('underfunded') || lower.includes('balance too low')) {
    const err = KNOWN_CONTRACT_ERRORS[ContractErrorCode.InsufficientBalance];
    return {
      rawError: rawString,
      code: err.code,
      name: err.name,
      title: err.title,
      message: err.message,
      suggestedFix: err.suggestedFix,
      category: err.category,
      technicalDetails: rawString,
      timestamp,
    };
  }

  // 3. User Rejected in Freighter Wallet
  if (
    lower.includes('user declined') ||
    lower.includes('declined to sign') ||
    lower.includes('rejected by user') ||
    lower.includes('user cancelled')
  ) {
    return {
      rawError: rawString,
      code: 'USER_REJECTED',
      name: 'UserRejected',
      title: 'Transaction Cancelled',
      message: 'You declined the transaction signature request in Freighter.',
      suggestedFix: 'Re-trigger the action and click "Sign" or "Approve" in the Freighter popup window.',
      category: 'wallet',
      technicalDetails: rawString,
      timestamp,
    };
  }

  // 4. Freighter Not Connected / Missing
  if (lower.includes('freighter') && (lower.includes('not installed') || lower.includes('not connected'))) {
    return {
      rawError: rawString,
      code: 'WALLET_DISCONNECTED',
      name: 'FreighterNotInstalled',
      title: 'Freighter Extension Required',
      message: 'Freighter wallet extension was not detected or is not connected to this dApp.',
      suggestedFix: 'Install Freighter from https://www.freighter.app and ensure your wallet is unlocked.',
      category: 'wallet',
      technicalDetails: rawString,
      timestamp,
    };
  }

  // 5. Host Error (WasmVm / Budget / Storage)
  if (lower.includes('hosterror') || lower.includes('wasmi') || lower.includes('wasmvmpanic')) {
    return {
      rawError: rawString,
      code: 'HOST_VM_ERROR',
      name: 'SorobanHostError',
      title: 'Soroban VM Execution Error',
      message: 'The Stellar Soroban host environment encountered a VM or resource limit error.',
      suggestedFix: 'Check that invocation parameters and token addresses are valid Soroban contracts.',
      category: 'rpc',
      technicalDetails: rawString,
      timestamp,
    };
  }

  // 6. Generic Network / RPC Failure
  if (lower.includes('network') || lower.includes('failed to fetch') || lower.includes('timeout')) {
    return {
      rawError: rawString,
      code: 'NETWORK_ERROR',
      name: 'StellarRpcError',
      title: 'Stellar RPC Network Timeout',
      message: 'Unable to reach the Stellar Soroban RPC node to simulate or submit the transaction.',
      suggestedFix: 'Verify your internet connection and check if the Stellar Testnet is currently undergoing maintenance.',
      category: 'rpc',
      technicalDetails: rawString,
      timestamp,
    };
  }

  // 7. Generic Fallback
  return {
    rawError: rawString,
    code: 'UNKNOWN_ERROR',
    name: 'UnknownContractError',
    title: 'Transaction Reverted',
    message: rawString.length > 120 ? `${rawString.slice(0, 117)}...` : rawString,
    suggestedFix: 'Click "View Details" and copy the diagnostic report to send to TrustPay support.',
    category: 'unknown',
    technicalDetails: rawString,
    timestamp,
  };
}

/**
 * Formats a decoded error report into formatted JSON for copying to clipboard or bug reports.
 */
export function formatDiagnosticsJson(decoded: DecodedSorobanError): string {
  return JSON.stringify(
    {
      app: 'TrustPay Escrow',
      type: 'SOROBAN_TRANSACTION_DIAGNOSTICS',
      timestamp: decoded.timestamp,
      errorCode: decoded.code,
      errorName: decoded.name,
      title: decoded.title,
      friendlyExplanation: decoded.message,
      suggestedRemediation: decoded.suggestedFix,
      category: decoded.category,
      rawError: decoded.rawError,
      userAgent: typeof navigator !== 'undefined' ? navigator.userAgent : 'Node/SSR',
    },
    null,
    2
  );
}

/**
 * Copies diagnostic error payload to user clipboard.
 */
export async function copyDiagnosticsToClipboard(decoded: DecodedSorobanError): Promise<boolean> {
  const payload = formatDiagnosticsJson(decoded);
  try {
    if (typeof navigator !== 'undefined' && navigator.clipboard) {
      await navigator.clipboard.writeText(payload);
      return true;
    }
    return false;
  } catch (err) {
    return false;
  }
}

