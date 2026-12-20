import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { fakeSupabase } from './helpers/fakeSupabase.js';
import { ARBITER, CLIENT, FREELANCER, OUTSIDER, USERS, bearer } from './helpers/actors.js';

vi.mock('../config/supabase.js', async () => {
  const { fakeSupabase } = await import('./helpers/fakeSupabase.js');
  return { supabase: fakeSupabase };
});

const { app } = await import('../app.js');
const { notificationQueue } = await import('../modules/notifications/notificationQueue.service.js');

afterEach(() => notificationQueue.drain());
const { MILESTONE_TRANSITIONS } = await import('../modules/milestones/milestone.controller.js');

const PROJECT_ID = 'proj-343';
const MILESTONE_ID = 'ms-343';
const STATUSES = ['pending', 'submitted', 'in_revision', 'approved', 'disputed'] as const;

function seed(milestone: Record<string, any> = {}) {
  fakeSupabase.reset({
    users: USERS,
    projects: [
      {
        id: PROJECT_ID,
        title: 'Milestone project',
        client_id: 'user-client',
        freelancer_id: 'user-freelancer',
        arbiter_id: 'user-arbiter',
        status: 'in_progress',
      },
    ],
    milestones: [
      {
        id: MILESTONE_ID,
        project_id: PROJECT_ID,
        milestone_index: 0,
        title: 'Design',
        amount: 100,
        status: 'pending',
        revision_limit: 2,
        revisions_remaining: null,
        ...milestone,
      },
    ],
  });
}

const milestone = () => fakeSupabase.row('milestones', MILESTONE_ID)!;
const notifications = () => fakeSupabase.table('notifications');

const setStatus = (as: string, body: Record<string, any>) =>
  request(app)
    .patch(`/api/milestones/${MILESTONE_ID}/status`)
    .set('Authorization', bearer(as))
    .send(body);

describe('POST /api/milestones — client-only creation (#343)', () => {
  beforeEach(() => seed());
  const body = { projectId: PROJECT_ID, milestones: [{ title: 'Extra', amount: 50 }] };

  it.each([
    ['freelancer', FREELANCER],
    ['arbiter', ARBITER],
    ['outsider', OUTSIDER],
  ])('rejects the %s with 403', async (_label, actor) => {
    const res = await request(app).post('/api/milestones').set('Authorization', bearer(actor)).send(body);
    expect(res.status).toBe(403);
    expect(fakeSupabase.table('milestones')).toHaveLength(1);
  });

  it('allows the client', async () => {
    const res = await request(app).post('/api/milestones').set('Authorization', bearer(CLIENT)).send(body);
    expect(res.status).toBe(201);
    expect(fakeSupabase.table('milestones')).toHaveLength(2);
  });

  it('returns 404 for an unknown project', async () => {
    const res = await request(app)
      .post('/api/milestones')
      .set('Authorization', bearer(CLIENT))
      .send({ ...body, projectId: 'nope' });
    expect(res.status).toBe(404);
  });
});

describe('PATCH /api/milestones/:id/status — role checks (#343)', () => {
  it.each([FREELANCER, OUTSIDER, ARBITER])('blocks non-client %s from approving (403)', async (actor) => {
    seed({ status: 'submitted' });
    const res = await setStatus(actor, { status: 'approved' });
    expect(res.status).toBe(403);
    expect(milestone().status).toBe('submitted');
  });

  it.each([CLIENT, OUTSIDER, ARBITER])('blocks non-freelancer %s from submitting (403)', async (actor) => {
    seed({ status: 'pending' });
    const res = await setStatus(actor, { status: 'submitted', deliverable_hash: 'abc' });
    expect(res.status).toBe(403);
    expect(milestone().status).toBe('pending');
  });

  it.each([FREELANCER, OUTSIDER])('blocks %s from forcing in_revision (403)', async (actor) => {
    seed({ status: 'submitted' });
    expect((await setStatus(actor, { status: 'in_revision' })).status).toBe(403);
  });

  it('blocks an outsider or arbiter from raising a milestone dispute (403)', async () => {
    seed({ status: 'submitted' });
    expect((await setStatus(OUTSIDER, { status: 'disputed' })).status).toBe(403);
    expect((await setStatus(ARBITER, { status: 'disputed' })).status).toBe(403);
  });

  it('freelancer submits, client approves; notifications carry the authenticated actor, not a spoofed one', async () => {
    seed({ status: 'pending' });
    const submit = await setStatus(FREELANCER, {
      status: 'submitted',
      deliverable_hash: 'hash-1',
      actor_address: OUTSIDER,
    });
    expect(submit.status).toBe(200);
    expect(milestone().status).toBe('submitted');
    expect(milestone().auto_release_at).toBeTruthy();

    const approve = await setStatus(CLIENT, { status: 'approved', actor_address: OUTSIDER });
    expect(approve.status).toBe(200);
    expect(milestone().status).toBe('approved');
    expect(milestone().auto_release_at).toBeNull();

    await notificationQueue.drain();
    const senders = notifications().map((n) => n.sender_address);
    expect(senders).toEqual(expect.arrayContaining([FREELANCER, CLIENT]));
    expect(senders).not.toContain(OUTSIDER);
  });

  it('in_revision via the status endpoint consumes the revision budget', async () => {
    seed({ status: 'submitted', revisions_remaining: 0 });
    const res = await setStatus(CLIENT, { status: 'in_revision', revision_note: 'again' });
    expect(res.status).toBe(409);
    expect(milestone().status).toBe('submitted');
  });
});

describe('PATCH /api/milestones/:id/status — FSM transition matrix (#343)', () => {
  // Use whichever participant is authorized for the target so only the FSM decides the outcome.
  const actorFor = (to: string) => (to === 'submitted' ? FREELANCER : CLIENT);
  const legal = new Set([
    'pending->submitted',
    'in_revision->submitted',
    'submitted->approved',
    'submitted->in_revision',
    'submitted->disputed',
    'pending->disputed',
    'in_revision->disputed',
  ]);

  const cases = STATUSES.flatMap((from) =>
    STATUSES.filter((to) => to !== 'pending').map((to) => [from, to] as const)
  );

  it.each(cases)('%s -> %s', async (from, to) => {
    seed({ status: from });
    const res = await setStatus(actorFor(to), { status: to, revision_note: 'fix it' });
    if (legal.has(`${from}->${to}`)) {
      expect(res.status).toBe(200);
      expect(milestone().status).toBe(to);
    } else {
      expect(res.status).toBe(409);
      expect(milestone().status).toBe(from);
    }
  });

  it('nobody may move a milestone back to pending', async () => {
    seed({ status: 'submitted' });
    expect(MILESTONE_TRANSITIONS.pending.roles).toHaveLength(0);
    expect((await setStatus(CLIENT, { status: 'pending' })).status).toBe(403);
  });

  it('rejects the classic pending -> approved jump', async () => {
    seed({ status: 'pending' });
    const res = await setStatus(CLIENT, { status: 'approved' });
    expect(res.status).toBe(409);
    expect(res.body.error).toContain("'pending' -> 'approved'");
  });
});

describe('POST /api/milestones/:id/request-revision (#343)', () => {
  const ask = (as: string, body: Record<string, any> = { revision_note: 'Please fix the header' }) =>
    request(app)
      .post(`/api/milestones/${MILESTONE_ID}/request-revision`)
      .set('Authorization', bearer(as))
      .send(body);

  it.each([FREELANCER, OUTSIDER, ARBITER])('blocks non-client %s (403)', async (actor) => {
    seed({ status: 'submitted' });
    expect((await ask(actor)).status).toBe(403);
    expect(milestone().status).toBe('submitted');
  });

  it('lets the client request a revision and attributes it to the authenticated wallet', async () => {
    seed({ status: 'submitted' });
    const res = await ask(CLIENT, { revision_note: 'Please fix the header', actor_address: OUTSIDER });
    expect(res.status).toBe(200);
    expect(milestone()).toMatchObject({ status: 'in_revision', revisions_remaining: 1 });

    await notificationQueue.drain();
    expect(notifications().at(-1)).toMatchObject({ recipient_address: FREELANCER, sender_address: CLIENT });
  });

  it('rejects revision requests on a non-submitted milestone (409)', async () => {
    seed({ status: 'pending' });
    expect((await ask(CLIENT)).status).toBe(409);
  });
});
