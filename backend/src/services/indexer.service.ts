import { appendIndexedAuditEvent } from './auditLog.service.js';
import { randomUUID } from 'crypto';
import { rpc, scValToNative, StrKey, xdr } from '@stellar/stellar-sdk';
import { supabase } from '../config/supabase.js';
import { prisma } from '../config/prisma.js';
import { env } from '../config/env.js';
import { logger } from '../shared/utils/logger.js';
import { invalidateCache } from '../shared/middleware/cache.js';
import { createNotification } from '../modules/notifications/notification.service.js';
import { resolveDisputesFromChain } from '../modules/disputes/dispute.service.js';
import { upsertUserIdByAddress } from '../modules/projects/project.controller.js';
import { realtimeService } from './realtime.service.js';
import {
  distributedLock,
  DistributedLockManager,
  type LockLease,
} from '../shared/utils/distributedLock.js';

export const INDEXER_LOCK_KEY = 'trustpay:lock:soroban-indexer';

export interface ParsedEvent {
  id: string;
  type: string;
  ledger: number;
  ledgerClosedAt?: string;
  contractId: string;
  txHash?: string;
  topics: string[];
  topicString: string;
  data: any;
}

export interface IndexerStats {
  totalEventsProcessed: number;
  lastLedgerProcessed: number;
  lastPollTimestamp: number | null;
  isRunning: boolean;
  /** Cursor stored in `indexer_state`: every event up to and including this ledger is processed. */
  persistedLedger: number | null;
  /** Latest ledger reported by the RPC node. */
  latestNetworkLedger: number | null;
  /** How far the cursor trails the network; null until both are known. */
  lagLedgers: number | null;
}

const INDEXER_STATE_ID = 'soroban_escrow_indexer';
const EVENTS_PAGE_SIZE = 100;
const FIRST_BOOT_LOOKBACK_LEDGERS = 50;
/** A cursor this far ahead of the network cannot be RPC node lag: the (test) network was reset. */
const NETWORK_RESET_THRESHOLD_LEDGERS = 1000;
const CURSOR_DB_TIMEOUT_MS = 5000;
/** Escrow tokens use 7 decimals, so on-chain i128 amounts are 1e7 times the database amounts. */
const STROOPS_PER_UNIT = 10_000_000n;

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: NodeJS.Timeout;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('DB Timeout')), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Converts a database amount (e.g. 12.5) to stroops without accumulating float error. */
function toStroops(amount: unknown): bigint {
  return BigInt(Math.round(Number(amount || 0) * Number(STROOPS_PER_UNIT)));
}

function fromStroops(stroops: bigint): number {
  return Number(stroops) / Number(STROOPS_PER_UNIT);
}

/**
 * Unwraps a Supabase result. Supabase reports failures in `error` instead of throwing, so without
 * this a failed write would look like success and the event would never be retried.
 */
function unwrap<T>(result: { data: T; error: any }): T {
  if (result.error) throw result.error;
  return result.data;
}

/** Finds the project bound to an on-chain id, using the contract to disambiguate redeployments. */
async function findProjectByOnchainId(projectIdOnChain: number, contractId: string): Promise<any | null> {
  const query = () => supabase.from('projects').select('*').eq('project_id_onchain', projectIdOnChain);
  const result = await query().maybeSingle();
  if (result.error?.code !== 'PGRST116') return unwrap(result);

  // Several rows share this id, e.g. because ids restarted at 1 on a new contract deployment
  const scoped = await query().eq('contract_id', contractId).maybeSingle();
  if (scoped.error?.code === 'PGRST116') {
    logger.warn(`[Indexer] Several projects are bound to on-chain id ${projectIdOnChain} of ${contractId}; skipping`);
    return null;
  }
  return unwrap(scoped);
}

function broadcastOnchainEvent(projectId: string, event: ParsedEvent, payload: Record<string, unknown>): void {
  try {
    realtimeService.broadcastToProject(projectId, 'onchain_event', {
      topic: event.topicString,
      ...payload,
      ledger: event.ledger,
    });
  } catch (rtErr) {
    logger.warn(`Failed to broadcast onchain event to project ${projectId}:`, rtErr);
  }
}

/** Applies a status-only project transition. Returns the project, or null when it is not tracked here. */
async function applyProjectStatus(event: ParsedEvent, status: string): Promise<any | null> {
  const [rawProjectId] = Array.isArray(event.data) ? event.data : [event.data];
  const project = await findProjectByOnchainId(Number(rawProjectId), event.contractId);
  if (!project) return null;

  await appendIndexedAuditEvent(project.id, event, { status });
  unwrap(await supabase.from('projects').update({ status }).eq('id', project.id));
  await invalidateCache(['cache:/api/projects*']);
  broadcastOnchainEvent(project.id, event, { status });
  return project;
}

/**
 * Finds the database project a `project.created` event belongs to. The client alone is ambiguous,
 * so the funded total must also equal the project's budget or milestone sum. When several projects
 * still qualify nothing is bound: a missing link is repaired by the client's own
 * PATCH /api/projects/:id, whereas a wrong one corrupts two projects.
 */
async function matchCreatedProject(clientId: string, totalStroops: bigint): Promise<any | null> {
  const unlinked: any[] =
    unwrap(
      await supabase
        .from('projects')
        .select('id, budget')
        .eq('client_id', clientId)
        .is('project_id_onchain', null)
        .in('status', ['draft', 'open', 'in_progress'])
    ) || [];
  if (unlinked.length === 0) return null;

  const milestones: any[] =
    unwrap(await supabase.from('milestones').select('project_id, amount').in('project_id', unlinked.map((p) => p.id))) || [];

  const matches = unlinked.filter((p) => {
    const milestoneSum = milestones
      .filter((m) => m.project_id === p.id)
      .reduce((sum, m) => sum + toStroops(m.amount), 0n);
    return toStroops(p.budget) === totalStroops || milestoneSum === totalStroops;
  });
  if (matches.length > 1) {
    logger.warn(`[Indexer] project.created matches ${matches.length} projects of client ${clientId}; leaving them unlinked`);
  }
  return matches.length === 1 ? matches[0] : null;
}

// In-memory LRU / deduplication caches for fast sub-second idempotency checks
const MAX_CACHE_SIZE = 10000;
const processedTxHashes = new Set<string>();
const processedEventIds = new Set<string>();

function addToDeduplicationCache(eventId: string, txHash?: string): void {
  if (processedEventIds.size >= MAX_CACHE_SIZE) {
    const firstItem = processedEventIds.values().next().value;
    if (firstItem) processedEventIds.delete(firstItem);
  }
  processedEventIds.add(eventId);

  if (txHash) {
    if (processedTxHashes.size >= MAX_CACHE_SIZE) {
      const firstTx = processedTxHashes.values().next().value;
      if (firstTx) processedTxHashes.delete(firstTx);
    }
    processedTxHashes.add(txHash);
  }
}

/**
 * Checks whether an event or transaction has already been indexed and processed.
 */
export async function isEventAlreadyProcessed(eventId: string, txHash?: string): Promise<boolean> {
  if (processedEventIds.has(eventId)) {
    return true;
  }
  if (txHash && processedTxHashes.has(txHash)) {
    return true;
  }

  // Fast-path: In test environment or when database is offline, rely on memory cache to prevent network timeouts
  if (env.nodeEnv === 'test' || !env.databaseUrl) {
    return false;
  }

  try {
    const existing = await Promise.race([
      prisma.processedEvent.findFirst({
        where: {
          OR: [
            { eventId },
            ...(txHash ? [{ txHash }] : []),
          ],
        },
        select: { id: true },
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('DB Timeout')), 1000)),
    ]);

    if (existing) {
      addToDeduplicationCache(eventId, txHash);
      return true;
    }
  } catch {
    // Database check fallback: if database is unreachable or times out, rely on memory
  }

  return false;
}

/**
 * Persists processed event record for auditability and ledger sync idempotency.
 */
export async function recordProcessedEvent(event: ParsedEvent): Promise<void> {
  addToDeduplicationCache(event.id, event.txHash);

  // Skip remote database write in test environment if database is offline
  if (env.nodeEnv === 'test' || !env.databaseUrl) {
    return;
  }

  try {
    await Promise.race([
      prisma.processedEvent.create({
        data: {
          eventId: event.id,
          txHash: event.txHash || null,
          contractId: event.contractId,
          topic: event.topicString,
          ledger: BigInt(event.ledger),
          ledgerClosedAt: event.ledgerClosedAt ? new Date(event.ledgerClosedAt) : null,
          dataJson: JSON.stringify(event.data, (_, v) => (typeof v === 'bigint' ? v.toString() : v)),
          status: 'processed',
        },
      }),
      new Promise((_, reject) => setTimeout(() => reject(new Error('DB Timeout')), 1000)),
    ]);
  } catch (err) {
    logger.debug?.('Could not insert processedEvent in database (ignoring if offline):', err);
  }
}

/**
 * Safely parses a raw event from Soroban RPC into a typed, native JavaScript structure.
 */
export function parseSorobanEvent(rawEvent: any): ParsedEvent | null {
  if (!rawEvent) return null;
  try {
    const contractIdStr =
      typeof rawEvent.contractId === 'string'
        ? rawEvent.contractId
        : rawEvent.contractId?.contractId?.() ||
          rawEvent.contractId?.toString?.() ||
          '';

    let topics: string[] = [];
    if (Array.isArray(rawEvent.topic)) {
      topics = rawEvent.topic.map((t: any) => {
        try {
          if (t instanceof xdr.ScVal) {
            const native = scValToNative(t as any);
            return typeof native === 'symbol' ? native.description || String(native) : String(native);
          }
          return String(t);
        } catch {
          return String(t);
        }
      });
    }

    let data: any = null;
    if (rawEvent.value) {
      try {
        if (rawEvent.value instanceof xdr.ScVal) {
          data = scValToNative(rawEvent.value as any);
        } else {
          data = rawEvent.value;
        }
      } catch {
        data = rawEvent.value;
      }
    }

    return {
      id: String(rawEvent.id || `${rawEvent.ledger || 0}-${Date.now()}`),
      type: String(rawEvent.type || 'contract'),
      ledger: Number(rawEvent.ledger || 0),
      ledgerClosedAt: rawEvent.ledgerClosedAt ? String(rawEvent.ledgerClosedAt) : undefined,
      contractId: contractIdStr,
      txHash: rawEvent.txHash ? String(rawEvent.txHash) : undefined,
      topics,
      topicString: topics.join('.'),
      data,
    };
  } catch (err: any) {
    logger.error('Error parsing raw Soroban event:', err);
    return null;
  }
}

/**
 * Synchronizes project and milestone states in Supabase/Prisma based on on-chain events.
 */
export async function syncEventToDatabase(event: ParsedEvent): Promise<boolean> {
  const { topicString, data, txHash, ledger } = event;

  logger.info(`[Indexer] Processing on-chain event '${topicString}' (tx: ${txHash || 'N/A'}, ledger: ${ledger})`);

  try {
    // 1. Milestone Approved (by client or timelock)
    if (topicString === 'milestone.approved' || topicString === 'milestone.auto_rel') {
      const isAutoRelease = topicString === 'milestone.auto_rel';
      const [rawProjectId, rawMilestoneIndex] = Array.isArray(data) ? data : [data, 0];
      const projectIdOnChain = Number(rawProjectId);
      const milestoneIndex = Number(rawMilestoneIndex);

      const project = await findProjectByOnchainId(projectIdOnChain, event.contractId);

      if (project) {
        await appendIndexedAuditEvent(project.id, event, { milestoneIndex });
        const updatedMilestones = unwrap(
          await supabase
            .from('milestones')
            .update({
              status: 'approved',
              auto_release_at: null,
            })
            .eq('project_id', project.id)
            .eq('milestone_index', milestoneIndex)
            .select('*')
        );

        // Check if all milestones are now approved
        const allMilestones = unwrap(
          await supabase
            .from('milestones')
            .select('status')
            .eq('project_id', project.id)
        );

        const allApproved =
          allMilestones &&
          allMilestones.length > 0 &&
          allMilestones.every((m: any) => m.status === 'approved');

        if (allApproved) {
          unwrap(
            await supabase
              .from('projects')
              .update({ status: 'completed' })
              .eq('id', project.id)
          );
        }

        // Cache invalidation & notification
        await invalidateCache(['cache:/api/projects*']);

        // Real-time broadcast to project SSE stream
        broadcastOnchainEvent(project.id, event, {
          milestoneIndex,
          status: 'approved',
          allApproved: !!allApproved,
        });

        if (updatedMilestones?.length && project.freelancer_id) {
          const { data: freelancer } = await supabase
            .from('users')
            .select('stellar_address')
            .eq('id', project.freelancer_id)
            .maybeSingle();

          if (freelancer?.stellar_address) {
            await createNotification({
              recipient_address: freelancer.stellar_address,
              project_id: project.id,
              type: allApproved ? 'escrow_final_release' : 'milestone_approved',
              title: allApproved ? 'Final Escrow Payout Received'
                : isAutoRelease ? 'Milestone Auto-Released! ⚡💰' : 'Milestone Approved! 💰',
              message: `Milestone #${milestoneIndex + 1} for '${project.title}' was approved on-chain and funds released.`,
              link: `/projects/${project.id}`,
            });
          }
        }
      }
      return true;
    }

    // 2. Milestone Submitted
    if (topicString === 'milestone.submitted') {
      const [rawProjectId, rawMilestoneIndex, rawSubmittedAt] = Array.isArray(data) ? data : [data, 0, 0];
      const projectIdOnChain = Number(rawProjectId);
      const milestoneIndex = Number(rawMilestoneIndex);
      const submittedAtUnix = Number(rawSubmittedAt || Math.floor(Date.now() / 1000));
      const submittedAtDate = new Date(submittedAtUnix * 1000);
      const autoReleaseDate = new Date((submittedAtUnix + 7 * 24 * 60 * 60) * 1000);

      const project = await findProjectByOnchainId(projectIdOnChain, event.contractId);

      if (project) {
        await appendIndexedAuditEvent(project.id, event, { milestoneIndex });
        unwrap(
          await supabase
            .from('milestones')
            .update({
              status: 'submitted',
              submitted_at: submittedAtDate.toISOString(),
              auto_release_at: autoReleaseDate.toISOString(),
            })
            .eq('project_id', project.id)
            .eq('milestone_index', milestoneIndex)
        );

        await invalidateCache(['cache:/api/projects*']);

        broadcastOnchainEvent(project.id, event, {
          milestoneIndex,
          status: 'submitted',
          autoReleaseAt: autoReleaseDate.toISOString(),
        });
      }
      return true;
    }

    // 3. Milestone Revision Requested
    if (topicString === 'milestone.revision') {
      const [rawProjectId, rawMilestoneIndex, rawRevisionsRemaining] = Array.isArray(data)
        ? data
        : [data, 0, 0];
      const projectIdOnChain = Number(rawProjectId);
      const milestoneIndex = Number(rawMilestoneIndex);
      const revisionsRemaining = Number(rawRevisionsRemaining);

      const project = await findProjectByOnchainId(projectIdOnChain, event.contractId);

      if (project) {
        await appendIndexedAuditEvent(project.id, event, { milestoneIndex });
        unwrap(
          await supabase
            .from('milestones')
            .update({
              status: 'in_revision',
              revisions_remaining: revisionsRemaining,
              submitted_at: null,
              auto_release_at: null,
            })
            .eq('project_id', project.id)
            .eq('milestone_index', milestoneIndex)
        );

        await invalidateCache(['cache:/api/projects*']);

        broadcastOnchainEvent(project.id, event, {
          milestoneIndex,
          status: 'in_revision',
          revisionsRemaining,
        });
      }
      return true;
    }

    // 4. Project Created / Initialized on-chain
    if (topicString === 'project.created') {
      const [rawProjectId, clientAddress, rawTotalAmount] = Array.isArray(data) ? data : [data, '', 0];
      const projectIdOnChain = Number(rawProjectId);

      const client = unwrap(
        await supabase.from('users').select('id').eq('stellar_address', String(clientAddress)).maybeSingle()
      );
      // The client usually stores the id itself when creating the project; then nothing is left to link
      const tracked = await findProjectByOnchainId(projectIdOnChain, event.contractId);
      if (tracked) await appendIndexedAuditEvent(tracked.id, event, { projectIdOnChain });
      if (client && !tracked) {
        const match = await matchCreatedProject(client.id, BigInt(rawTotalAmount ?? 0));
        if (match) {
          // The null check keeps this from overwriting a link written since the lookup
          const linked = unwrap(
            await supabase
              .from('projects')
              .update({ project_id_onchain: projectIdOnChain, status: 'in_progress' })
              .eq('id', match.id)
              .is('project_id_onchain', null)
              .select('id')
              .maybeSingle()
          );
          if (linked) {
            await appendIndexedAuditEvent(match.id, event, { projectIdOnChain });
            await invalidateCache(['cache:/api/projects*']);
            broadcastOnchainEvent(match.id, event, { projectIdOnChain, status: 'in_progress' });
          }
        }
      }
      return true;
    }

    // 5. Freelancer Assigned on-chain (Option B award)
    if (topicString === 'project.assigned') {
      const [rawProjectId, rawFreelancerAddress] = Array.isArray(data) ? data : [data, ''];
      const freelancerAddress = String(rawFreelancerAddress);

      const project = await findProjectByOnchainId(Number(rawProjectId), event.contractId);
      const existing = unwrap(
        await supabase.from('users').select('id').eq('stellar_address', freelancerAddress).maybeSingle()
      );

      if (project) {
        await appendIndexedAuditEvent(project.id, event, { freelancerAddress });
        let freelancerId: string | null = existing?.id ?? null;
        if (!freelancerId) {
          if (!StrKey.isValidEd25519PublicKey(freelancerAddress)) {
            logger.warn(`[Indexer] Ignoring assignment to non-account address '${freelancerAddress}'`);
            return true;
          }
          // The freelancer has never signed in: provision their row so the assignment is kept
          freelancerId = await upsertUserIdByAddress(freelancerAddress, 'freelancer');
          if (!freelancerId) throw new Error(`Could not provision user ${freelancerAddress}`);
        }

        unwrap(
          await supabase
            .from('projects')
            .update({ freelancer_id: freelancerId, status: 'in_progress' })
            .eq('id', project.id)
        );
        await invalidateCache(['cache:/api/projects*']);
        broadcastOnchainEvent(project.id, event, { freelancerAddress, status: 'in_progress' });
      }
      return true;
    }

    // 6. Project Cancelled / Refunded (Option B cancellation)
    if (topicString === 'project.cancelled') {
      await applyProjectStatus(event, 'cancelled');
      return true;
    }

    // 7. Project Disputed
    if (topicString === 'project.disputed') {
      await applyProjectStatus(event, 'disputed');
      return true;
    }

    // 8. Dispute settled, by arbiter ruling or by the 14-day inactivity timeout
    if (topicString === 'project.resolved' || topicString === 'dispute.timeout') {
      const project = await applyProjectStatus(event, 'completed');
      if (project) {
        const [, clientAmount, freelancerAmount] = Array.isArray(data) ? data : [];
        const split =
          clientAmount !== undefined && freelancerAmount !== undefined
            ? ` Client received ${fromStroops(BigInt(clientAmount))}, freelancer received ${fromStroops(BigInt(freelancerAmount))}.`
            : '';
        const cause = topicString === 'dispute.timeout' ? 'Settled on-chain after arbiter inactivity.' : 'Settled on-chain.';
        await resolveDisputesFromChain(project.id, `${cause}${split}${txHash ? ` Transaction: ${txHash}` : ''}`);
      }
      return true;
    }

    // 9. Yield Accrued: 70% to the client, 30% to the platform, rounded like the contract's payout
    if (topicString === 'yield.accrued') {
      const [rawProjectId, rawAmount] = Array.isArray(data) ? data : [data, 0];
      const amount = BigInt(rawAmount ?? 0);
      const project = await findProjectByOnchainId(Number(rawProjectId), event.contractId);

      if (project) await appendIndexedAuditEvent(project.id, event, { amount: amount.toString() });
      if (project && amount !== 0n) {
        const clientShare = (amount * 70n) / 100n;
        const yieldEarnedClient = fromStroops(toStroops(project.yield_earned_client) + clientShare);
        const yieldEarnedPlatform = fromStroops(toStroops(project.yield_earned_platform) + amount - clientShare);

        // Compare-and-set on the value read above, so a concurrent increment is never overwritten
        const update = supabase
          .from('projects')
          .update({ yield_earned_client: yieldEarnedClient, yield_earned_platform: yieldEarnedPlatform })
          .eq('id', project.id);
        const previous = project.yield_earned_client;
        const guarded =
          previous === null || previous === undefined
            ? update.is('yield_earned_client', null)
            : update.eq('yield_earned_client', previous);
        if (!unwrap(await guarded.select('id').maybeSingle())) {
          throw new Error(`Yield of project ${project.id} changed concurrently`);
        }

        await invalidateCache(['cache:/api/projects*']);
        broadcastOnchainEvent(project.id, event, {
          yieldAccrued: fromStroops(amount),
          yieldEarnedClient,
          yieldEarnedPlatform,
        });
      }
      return true;
    }

    return true;
  } catch (err: any) {
    logger.error(`Error syncing event '${topicString}' to database:`, err);
    return false;
  }
}

/** Extracts the ledger from an RPC paging token (`<TOID>-<event index>`; the TOID's high 32 bits). */
function ledgerFromCursor(cursor?: string): number | null {
  const toid = /^(\d+)-\d+$/.exec(cursor || '')?.[1];
  return toid ? Number(BigInt(toid) >> 32n) : null;
}

/**
 * Main Indexer Service Class
 */
export class SorobanIndexerService {
  private rpcServer: rpc.Server;
  private contractId: string;
  private pollIntervalMs: number;
  private lockManager: DistributedLockManager;
  private lockKey: string;
  private lockTtlMs: number;
  private instanceToken: string;
  private activeLease: LockLease | null = null;
  private timer: NodeJS.Timeout | null = null;
  private isProcessing = false;
  private currentLedger: number = 0;
  private stats: IndexerStats = {
    totalEventsProcessed: 0,
    lastLedgerProcessed: 0,
    lastPollTimestamp: null,
    isRunning: false,
    persistedLedger: null,
    latestNetworkLedger: null,
    lagLedgers: null,
  };

  constructor(options?: {
    rpcUrl?: string;
    contractId?: string;
    pollIntervalMs?: number;
    lockManager?: DistributedLockManager;
    lockKey?: string;
    lockTtlMs?: number;
    instanceToken?: string;
  }) {
    const rpcUrl = options?.rpcUrl || env.sorobanRpcUrl || 'https://soroban-testnet.stellar.org';
    this.rpcServer = new rpc.Server(rpcUrl, {
      allowHttp: rpcUrl.startsWith('http://'),
    });
    this.contractId = options?.contractId || env.escrowContractId;
    this.pollIntervalMs = options?.pollIntervalMs || env.indexerPollIntervalMs || 5000;
    this.lockManager = options?.lockManager || distributedLock;
    this.lockKey = options?.lockKey || INDEXER_LOCK_KEY;
    this.lockTtlMs = options?.lockTtlMs || Math.max(this.pollIntervalMs * 2, 10000);
    this.instanceToken = options?.instanceToken || randomUUID();
  }

  public getStats(): IndexerStats {
    const { latestNetworkLedger, persistedLedger } = this.stats;
    return {
      ...this.stats,
      lagLedgers:
        latestNetworkLedger === null || persistedLedger === null
          ? null
          : Math.max(0, latestNetworkLedger - persistedLedger),
    };
  }

  /** Reads the stored cursor. Returns null on first boot; throws when the database cannot answer. */
  private async loadPersistedLedger(): Promise<number | null> {
    if (!env.databaseUrl) {
      logger.warn('[Indexer] DATABASE_URL is not set: the ledger cursor will not survive restarts.');
      return null;
    }
    const state = await withTimeout(
      prisma.indexerState.findUnique({ where: { id: INDEXER_STATE_ID } }),
      CURSOR_DB_TIMEOUT_MS
    );
    const lastLedger = Number(state?.lastLedger ?? 0);
    return lastLedger > 0 ? lastLedger : null;
  }

  /**
   * Moves the cursor to `nextLedger` and checkpoints `nextLedger - 1` as fully processed. A failed
   * write is only logged: the next poll stores a newer cursor, and after a crash the replayed
   * events are skipped by the idempotency check.
   */
  private async checkpoint(nextLedger: number): Promise<void> {
    this.currentLedger = nextLedger;
    const lastLedger = nextLedger - 1;
    if (!env.databaseUrl || lastLedger < 1 || lastLedger === this.stats.persistedLedger) return;

    try {
      await withTimeout(
        prisma.indexerState.upsert({
          where: { id: INDEXER_STATE_ID },
          create: { id: INDEXER_STATE_ID, lastLedger: BigInt(lastLedger) },
          update: { lastLedger: BigInt(lastLedger) },
        }),
        CURSOR_DB_TIMEOUT_MS
      );
      this.stats.persistedLedger = lastLedger;
    } catch (err: any) {
      logger.warn(`[Indexer] Could not persist ledger cursor ${lastLedger}: ${err.message || err}`);
    }
  }

  /**
   * Initializes the starting ledger: resumes right after the persisted cursor, or on first boot
   * starts slightly behind the network.
   *
   * Throws if the database or (on first boot) the RPC node is unreachable. Guessing a start ledger
   * in that case would skip events for good, so the poll loop retries instead.
   */
  public async initStartingLedger(): Promise<number> {
    const persisted = await this.loadPersistedLedger();
    const latestSequence = Number((await this.rpcServer.getLatestLedger()).sequence || 0);
    this.stats.latestNetworkLedger = latestSequence;

    if (persisted !== null && persisted <= latestSequence + NETWORK_RESET_THRESHOLD_LEDGERS) {
      this.stats.persistedLedger = persisted;
      this.currentLedger = persisted + 1;
      logger.info(`[Indexer] Resuming from ledger ${this.currentLedger} (latest ledger: ${latestSequence})`);
      await this.clampToRetentionWindow();
      return this.currentLedger;
    }

    if (persisted !== null) {
      logger.warn(
        `[Indexer] Persisted ledger ${persisted} is far ahead of the network (${latestSequence}); assuming a network reset`
      );
    }
    this.currentLedger = Math.max(1, latestSequence - FIRST_BOOT_LOOKBACK_LEDGERS);
    logger.info(
      `[Indexer] Initialized starting ledger to ${this.currentLedger} (latest ledger: ${latestSequence})`
    );
    return this.currentLedger;
  }

  /** Moves the cursor up to the oldest ledger the RPC node still has. Returns whether it moved. */
  private async clampToRetentionWindow(): Promise<boolean> {
    let oldestLedger: number;
    try {
      oldestLedger = Number((await this.rpcServer.getHealth()).oldestLedger || 0);
    } catch (err: any) {
      logger.debug?.(`[Indexer] Could not query the RPC retention window: ${err.message || err}`);
      return false;
    }
    if (this.currentLedger >= oldestLedger) return false;

    logger.warn(
      `[Indexer] Ledgers ${this.currentLedger}-${oldestLedger - 1} are outside the RPC retention window; ` +
        `events in them cannot be indexed. Continuing from ledger ${oldestLedger}.`
    );
    this.currentLedger = oldestLedger;
    return true;
  }

  /** Fetches one page of events, clamping once if the start ledger has fallen out of retention. */
  private async fetchEvents(pageCursor?: string): Promise<rpc.Api.GetEventsResponse> {
    const request = () => {
      const filters: rpc.Api.EventFilter[] = [{ type: 'contract', contractIds: [this.contractId] }];
      return this.rpcServer.getEvents(
        pageCursor
          ? { filters, limit: EVENTS_PAGE_SIZE, cursor: pageCursor }
          : { filters, limit: EVENTS_PAGE_SIZE, startLedger: this.currentLedger }
      );
    };

    try {
      return await request();
    } catch (err: any) {
      const outOfRange = /startLedger|ledger range|retention/i.test(String(err?.message || err));
      if (!pageCursor && outOfRange && (await this.clampToRetentionWindow())) return request();
      throw err;
    }
  }

  /** Processes a single event. Returns false if it failed and has to be retried. */
  private async processEvent(raw: any): Promise<boolean> {
    const parsed = parseSorobanEvent(raw);
    if (!parsed) return true;

    // One transaction can emit several events (a timeout emits project.resolved and
    // dispute.timeout), so the transaction hash only identifies events that lack an id.
    if (await isEventAlreadyProcessed(parsed.id, raw.id ? undefined : parsed.txHash)) {
      logger.debug?.(`[Indexer] Skipping already processed event ${parsed.id}`);
      return true;
    }

    if (!(await syncEventToDatabase(parsed))) {
      logger.error(
        `[Indexer] Event ${parsed.id} ('${parsed.topicString}') failed; holding at ledger ${parsed.ledger} until it succeeds`
      );
      return false;
    }
    await recordProcessedEvent(parsed);

    this.stats.totalEventsProcessed++;
    if (parsed.ledger > this.stats.lastLedgerProcessed) {
      this.stats.lastLedgerProcessed = parsed.ledger;
    }
    return true;
  }

  /**
   * Executes a single polling cycle: fetches unindexed events and updates database.
   * Only the replica holding the distributed leader lock executes RPC polling (#364).
   */
  public async pollEventsOnce(): Promise<number> {
    if (this.isProcessing) {
      return 0;
    }

    const lease = await this.lockManager.acquireOrRenew(
      this.lockKey,
      this.instanceToken,
      this.lockTtlMs
    );
    if (!lease) {
      this.activeLease = null;
      return 0;
    }
    this.activeLease = lease;

    this.isProcessing = true;
    this.stats.lastPollTimestamp = Date.now();
    const processedBefore = this.stats.totalEventsProcessed;

    try {
      if (this.currentLedger === 0) {
        await this.initStartingLedger();
      }

      let pageCursor: string | undefined;
      while (true) {
        const response = await this.fetchEvents(pageCursor);
        const latestLedger = Number(response.latestLedger || 0);
        if (latestLedger > 0) this.stats.latestNetworkLedger = latestLedger;
        const events = response.events || [];

        for (const raw of events) {
          if (!(await this.processEvent(raw))) {
            await this.checkpoint(Math.max(this.currentLedger, Number(raw.ledger || 0)));
            return this.stats.totalEventsProcessed - processedBefore;
          }
        }

        if (events.length >= EVENTS_PAGE_SIZE) {
          // The last ledger of a full page may continue on the next one, so it is not complete yet
          const last = events[events.length - 1];
          await this.checkpoint(Math.max(this.currentLedger, Number(last.ledger || 0)));
          pageCursor = response.cursor || last.id;
          continue;
        }

        // RPC nodes scan a bounded number of ledgers per request, so a short page does not imply
        // that the network head was reached; the returned cursor tells how far the scan got.
        const scannedThrough = Math.min(ledgerFromCursor(response.cursor) ?? latestLedger, latestLedger);
        if (scannedThrough < this.currentLedger) break;
        await this.checkpoint(scannedThrough + 1);
        if (scannedThrough >= latestLedger) break;
        pageCursor = undefined;
      }
    } catch (err: any) {
      logger.warn(`[Indexer] Poll cycle warning (RPC may be busy or offline): ${err.message || err}`);
    } finally {
      this.isProcessing = false;
    }

    return this.stats.totalEventsProcessed - processedBefore;
  }

  /**
   * Starts the continuous background polling loop.
   */
  public start(): void {
    if (this.timer) {
      return;
    }

    this.stats.isRunning = true;
    logger.info(
      `[Indexer] Starting Soroban RPC Event Indexer for contract '${this.contractId}' (polling every ${this.pollIntervalMs}ms)...`
    );

    // Initial immediate poll
    this.pollEventsOnce();

    // Recurring background loop
    this.timer = setInterval(async () => {
      await this.pollEventsOnce();
    }, this.pollIntervalMs);
  }

  /**
   * Stops the background indexer loop and releases any active leader lock immediately.
   */
  public stop(): void {
    if (this.timer) {
      clearInterval(this.timer);
      this.timer = null;
    }
    this.stats.isRunning = false;
    if (this.activeLease) {
      const leaseToRelease = this.activeLease;
      this.activeLease = null;
      this.lockManager.release(leaseToRelease).catch((err) => {
        logger.warn(`[Indexer] Failed to release leader lock on stop: ${err?.message || err}`);
      });
    }
    logger.info('[Indexer] Stopped Soroban RPC Event Indexer.');
  }
}

// Global default singleton instance
export const defaultIndexer = new SorobanIndexerService();

export function startIndexerWorker(): SorobanIndexerService {
  if (env.indexerEnabled) {
    defaultIndexer.start();
  } else {
    logger.info('[Indexer] Soroban Event Indexer is disabled via INDEXER_ENABLED=false.');
  }
  return defaultIndexer;
}

export function stopIndexerWorker(): void {
  defaultIndexer.stop();
}
