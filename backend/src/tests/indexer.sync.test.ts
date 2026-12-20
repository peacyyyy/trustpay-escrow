import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';
import { fakeSupabase } from './helpers/fakeSupabase.js';
import { CLIENT, FREELANCER, USERS } from './helpers/actors.js';

const indexerState = vi.hoisted(() => ({ findUnique: vi.fn(), upsert: vi.fn() }));

vi.mock('../config/supabase.js', async () => {
  const { fakeSupabase } = await import('./helpers/fakeSupabase.js');
  return { supabase: fakeSupabase };
});
vi.mock('../config/prisma.js', () => ({ prisma: { indexerState, $executeRaw: vi.fn().mockResolvedValue(1) } }));

const { syncEventToDatabase, SorobanIndexerService } = await import('../services/indexer.service.js');
const { realtimeService } = await import('../services/realtime.service.js');
const { env } = await import('../config/env.js');
const { DistributedLockManager } = await import('../shared/utils/distributedLock.js');

const CONTRACT = 'CDLZFC3SYJYDZT7K67VZ75HPJVIEUVNIXF47ZG2FB2RMQQVU2HHGCYSC';
let seq = 0;
/** Already-decoded event; parseSorobanEvent passes plain topics and values through. */
const raw = (topic: string, value: any[], over: Record<string, any> = {}) => {
  const n = ++seq;
  return { id: `evt-${n}`, type: 'contract', ledger: 100, contractId: CONTRACT, txHash: `tx-${n}`, topic: topic.split('.'), value, ...over };
};
const event = (topic: string, data: any[]) => {
  const { topic: topics, value, ...rest } = raw(topic, data);
  return { ...rest, topics, topicString: topic, data: value };
};
const project = (id: string, over: Record<string, any> = {}) => ({
  id, title: id, client_id: 'user-client', freelancer_id: null, status: 'in_progress', budget: 100, project_id_onchain: null, ...over,
});
const seed = (projects: any[], extra: Record<string, any[]> = {}) => fakeSupabase.reset({ users: USERS, projects, ...extra });
const row = (id: string) => fakeSupabase.row('projects', id)!;
const usdc = (amount: number) => BigInt(amount) * 10_000_000n;
const dbDown = { code: '08006', message: 'connection failure' };

describe('Indexer event sync (#354)', () => {
  describe('project.created', () => {
    it('links the project with the funded amount, not the newest one', async () => {
      seed([project('old', { budget: 100, status: 'draft' }), project('new', { budget: 250, status: 'draft' })]);
      expect(await syncEventToDatabase(event('project.created', [7n, CLIENT, usdc(100)]))).toBe(true);
      expect(row('old')).toMatchObject({ project_id_onchain: 7, status: 'in_progress' });
      expect(row('new')).toMatchObject({ project_id_onchain: null, status: 'draft' });
    });

    it('matches on the milestone sum when it differs from the budget', async () => {
      seed([project('p', { budget: 500, status: 'open' })], {
        milestones: [{ id: 'm1', project_id: 'p', amount: 0.1 }, { id: 'm2', project_id: 'p', amount: 0.2 }],
      });
      await syncEventToDatabase(event('project.created', [7n, CLIENT, 3_000_000n]));
      expect(row('p').project_id_onchain).toBe(7);
    });

    it('binds nothing when the match is ambiguous or the amount is unknown', async () => {
      seed([project('a', { status: 'draft' }), project('b', { status: 'draft' })]);
      expect(await syncEventToDatabase(event('project.created', [7n, CLIENT, usdc(100)]))).toBe(true);
      expect(await syncEventToDatabase(event('project.created', [8n, CLIENT, usdc(1)]))).toBe(true);
      expect([row('a').project_id_onchain, row('b').project_id_onchain]).toEqual([null, null]);
    });

    it('does not touch another project when the id is already linked', async () => {
      seed([project('linked', { project_id_onchain: 7 }), project('other', { status: 'draft' })]);
      await syncEventToDatabase(event('project.created', [7n, CLIENT, usdc(100)]));
      expect(row('other').project_id_onchain).toBeNull();
    });
  });

  describe('project.assigned', () => {
    it('provisions a user for a brand-new freelancer wallet', async () => {
      seed([project('p', { project_id_onchain: 7 })]);
      const wallet = Keypair.random().publicKey();
      expect(await syncEventToDatabase(event('project.assigned', [7n, wallet]))).toBe(true);
      const user = fakeSupabase.table('users').find((u) => u.stellar_address === wallet)!;
      expect(user.role).toBe('freelancer');
      expect(row('p').freelancer_id).toBe(user.id);
    });

    it('reuses an existing user and creates none for untracked projects', async () => {
      seed([project('p', { project_id_onchain: 7 })]);
      await syncEventToDatabase(event('project.assigned', [7n, FREELANCER]));
      expect(row('p').freelancer_id).toBe('user-freelancer');
      await syncEventToDatabase(event('project.assigned', [99n, Keypair.random().publicKey()]));
      expect(fakeSupabase.table('users')).toHaveLength(USERS.length);
    });
  });

  it('marks cancelled escrows as cancelled, not completed', async () => {
    seed([project('p', { project_id_onchain: 7 })]);
    expect(await syncEventToDatabase(event('project.cancelled', [7n, usdc(100)]))).toBe(true);
    expect(row('p').status).toBe('cancelled');
  });

  it('splits accrued yield 70/30, accumulates it and broadcasts the update', async () => {
    const broadcast = vi.spyOn(realtimeService, 'broadcastToProject');
    seed([project('p', { project_id_onchain: 7, yield_earned_client: null, yield_earned_platform: null })]);
    await syncEventToDatabase(event('yield.accrued', [7n, usdc(10)]));
    expect(row('p')).toMatchObject({ yield_earned_client: 7, yield_earned_platform: 3 });
    expect(broadcast).toHaveBeenCalledWith('p', 'onchain_event', expect.objectContaining({ topic: 'yield.accrued', yieldEarnedClient: 7 }));

    // 11 stroops: the client's 70% is rounded down, the platform gets the remainder
    await syncEventToDatabase(event('yield.accrued', [7n, 11n]));
    expect(row('p')).toMatchObject({ yield_earned_client: 7.0000007, yield_earned_platform: 3.0000004 });
    broadcast.mockRestore();
  });

  it.each([
    ['project.resolved', 'Settled on-chain. Client received 60, freelancer received 40.'],
    ['dispute.timeout', 'Settled on-chain after arbiter inactivity.'],
  ])('%s completes the project and closes its open disputes (#355)', async (topic, details) => {
    seed([project('p', { project_id_onchain: 7, status: 'disputed', freelancer_id: 'user-freelancer' })], {
      disputes: [
        { id: 'open', project_id: 'p', status: 'open' },
        { id: 'ruled', project_id: 'p', status: 'resolved', resolution_details: 'Arbiter rationale' },
        { id: 'other', project_id: 'q', status: 'open' },
      ],
    });
    expect(await syncEventToDatabase(event(topic, [7n, usdc(60), usdc(40)]))).toBe(true);

    expect(row('p').status).toBe('completed');
    const dispute = (id: string) => fakeSupabase.row('disputes', id)!;
    expect(dispute('open')).toMatchObject({ status: 'resolved', resolved_by: 'on-chain' });
    expect(dispute('open').resolution_details).toContain(details);
    expect(dispute('ruled').resolution_details).toBe('Arbiter rationale');
    expect(dispute('other').status).toBe('open');
    expect(fakeSupabase.table('notifications').map((n) => n.recipient_address)).toEqual([CLIENT, FREELANCER]);
  });

  it.each([
    ['project.cancelled', [7n]],
    ['yield.accrued', [7n, 10n]],
    ['project.assigned', [7n, FREELANCER]],
  ])('reports failure when the database rejects the %s write', async (topic, data) => {
    seed([project('p', { project_id_onchain: 7 })]);
    fakeSupabase.failNext('projects', 'update', dbDown);
    expect(await syncEventToDatabase(event(topic, data))).toBe(false);
  });
});

describe('Indexer cursor (#351)', () => {
  let stored: bigint | null;
  const originalDatabaseUrl = env.databaseUrl;

  /** In-memory RPC node holding `events`, with a configurable scan limit and retention window. */
  function createService(latest: number, events: any[] = [], { oldest = 1, scanLimit = 10_000 } = {}) {
    const service = new SorobanIndexerService({
      contractId: CONTRACT,
      lockManager: new DistributedLockManager({ redisClient: null, usePostgresFallback: false }),
    });
    const toCursor = (ledger: number, index = 0) => `${(BigInt(ledger) << 32n) + BigInt(index)}-0`;
    const getEvents = vi.fn(async ({ startLedger, cursor, limit }: any) => {
      let from = startLedger;
      let skip = 0;
      if (cursor) {
        const toid = BigInt(cursor.split('-')[0]);
        from = Number(toid >> 32n);
        skip = Number(toid & 0xffffffffn);
      } else if (startLedger < oldest || startLedger > latest) {
        throw new Error(`startLedger must be within the ledger range: ${oldest} - ${latest}`);
      }
      const end = Math.min(from + scanLimit - 1, latest);
      const page = events.filter((e) => e.ledger >= from && e.ledger <= end).slice(skip, skip + limit);
      const full = page.length === limit;
      const last = page[page.length - 1];
      const index = full ? events.filter((e) => e.ledger === last.ledger).indexOf(last) + 1 : 0;
      return { events: page, latestLedger: latest, cursor: full ? toCursor(last.ledger, index) : toCursor(end, 0xffff) };
    });
    const server = {
      getEvents,
      getLatestLedger: vi.fn(async () => ({ sequence: latest })),
      getHealth: vi.fn(async () => ({ oldestLedger: oldest })),
    };
    (service as any).rpcServer = server;
    return { service, server };
  }

  beforeEach(() => {
    stored = null;
    env.databaseUrl = 'postgresql://test';
    indexerState.findUnique.mockReset().mockImplementation(async () => (stored === null ? null : { lastLedger: stored }));
    indexerState.upsert.mockReset().mockImplementation(async ({ update }: any) => {
      stored = update.lastLedger;
    });
    seed([project('p', { project_id_onchain: 7 })]);
  });
  afterEach(() => {
    env.databaseUrl = originalDatabaseUrl;
  });

  it('resumes at 50,001 after stopping at 50,000 while the network moved to 50,500', async () => {
    const first = createService(50_000);
    await first.service.pollEventsOnce();
    expect(first.server.getEvents.mock.calls[0][0].startLedger).toBe(49_950); // first boot: latest - 50
    expect(stored).toBe(50_000n);

    const second = createService(50_500, [raw('project.cancelled', [7n], { ledger: 50_200 })]);
    expect(await second.service.pollEventsOnce()).toBe(1);
    expect(second.server.getEvents.mock.calls[0][0].startLedger).toBe(50_001);
    expect(row('p').status).toBe('cancelled');
    expect(stored).toBe(50_500n);
    expect(second.service.getStats()).toMatchObject({ persistedLedger: 50_500, latestNetworkLedger: 50_500, lagLedgers: 0 });
  });

  it('clamps to the oldest ledger the RPC node still retains', async () => {
    stored = 1_000n;
    const { service, server } = createService(50_500, [], { oldest: 20_000 });
    await service.pollEventsOnce();
    expect(server.getEvents.mock.calls[0][0].startLedger).toBe(20_000);
    expect(stored).toBe(50_500n);
  });

  it('clamps when the cursor leaves the retention window while running', async () => {
    const { service, server } = createService(50_500, [], { oldest: 20_000 });
    (service as any).currentLedger = 1_000;
    await service.pollEventsOnce();
    expect(server.getEvents.mock.calls.map(([r]) => r.startLedger).slice(0, 2)).toEqual([1_000, 20_000]);
    expect(stored).toBe(50_500n);
  });

  it('starts over near the head after a network reset', async () => {
    stored = 9_000_000n;
    const { service } = createService(5_000);
    expect(await service.initStartingLedger()).toBe(4_950);
  });

  it('never guesses a start ledger while the database or RPC node is down', async () => {
    const { service, server } = createService(50_500);
    indexerState.findUnique.mockRejectedValueOnce(new Error('down'));
    await service.pollEventsOnce();
    server.getLatestLedger.mockRejectedValueOnce(new Error('down'));
    await service.pollEventsOnce();
    expect(server.getEvents).not.toHaveBeenCalled();
    expect(indexerState.upsert).not.toHaveBeenCalled();

    stored = 50_000n;
    await service.pollEventsOnce();
    expect(server.getEvents.mock.calls[0][0].startLedger).toBe(50_001);
  });

  it('reads every page and continues past the RPC scan limit', async () => {
    stored = 100n;
    const events = Array.from({ length: 250 }, () => raw('yield.accrued', [7n, 10n], { ledger: 150 }));
    events.push(raw('project.cancelled', [7n], { ledger: 900 }));
    const { service } = createService(1_000, events, { scanLimit: 300 });

    expect(await service.pollEventsOnce()).toBe(251);
    expect(row('p')).toMatchObject({ status: 'cancelled', yield_earned_client: 0.000175, yield_earned_platform: 0.000075 });
    expect(stored).toBe(1_000n);
  });

  it('holds the cursor at a failed event and retries it in order', async () => {
    stored = 100n;
    const { service } = createService(200, [
      raw('yield.accrued', [7n, 10n], { ledger: 110 }),
      raw('project.disputed', [7n], { ledger: 120 }),
      raw('project.resolved', [7n, 0n, 0n], { ledger: 130 }),
    ]);
    const originalTake = fakeSupabase.takeFailure.bind(fakeSupabase);
    const take = vi.spyOn(fakeSupabase, 'takeFailure');
    let updates = 0;
    take.mockImplementation((table, op) => (table === 'projects' && op === 'update' && ++updates === 2 ? dbDown : originalTake(table, op)));

    expect(await service.pollEventsOnce()).toBe(1);
    expect(stored).toBe(119n);
    expect(row('p').status).toBe('in_progress');

    expect(await service.pollEventsOnce()).toBe(2);
    expect(row('p')).toMatchObject({ status: 'completed', yield_earned_client: 0.0000007 });
    expect(stored).toBe(200n);
    take.mockRestore();
  });

  it('processes every event of a transaction that emits several', async () => {
    stored = 100n;
    const { service } = createService(200, [
      raw('project.resolved', [7n, 1n, 1n], { ledger: 110, txHash: 'same' }),
      raw('dispute.timeout', [7n, 1n, 1n], { ledger: 110, txHash: 'same' }),
    ]);
    expect(await service.pollEventsOnce()).toBe(2);
  });

  it('keeps indexing when the cursor cannot be written, and stores it later', async () => {
    const { service } = createService(50_500);
    indexerState.upsert.mockRejectedValueOnce(new Error('down'));
    await service.pollEventsOnce();
    expect(service.getStats().persistedLedger).toBeNull();
    (service as any).rpcServer = createService(50_501).server;
    await service.pollEventsOnce();
    expect(stored).toBe(50_501n);
  });
});
