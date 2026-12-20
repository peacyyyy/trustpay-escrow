import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import request from 'supertest';
import { fakeSupabase } from './helpers/fakeSupabase.js';
import { createPersonas, seedBaseTables } from './helpers/testHarness.js';

vi.mock('../config/supabase.js', async () => {
  const { fakeSupabase } = await import('./helpers/fakeSupabase.js');
  return { supabase: fakeSupabase };
});

const { app } = await import('../app.js');
const { notificationQueue } = await import('../modules/notifications/notificationQueue.service.js');

afterEach(() => notificationQueue.drain());

describe('Milestones End-to-End Lifecycle & RBAC Integration Suite (#365)', () => {
  const personas = createPersonas();
  const projectId = 'proj-ms-int';

  beforeEach(() => {
    seedBaseTables(personas, {
      projects: [
        {
          id: projectId,
          title: 'Full Lifecycle Escrow',
          client_id: personas.client.id,
          freelancer_id: personas.freelancer.id,
          arbiter_id: personas.arbiter.id,
          budget: 1000,
          status: 'in_progress',
        },
      ],
    });
  });

  it('enforces 401/403 on milestone creation, submission, revision, and approval', async () => {
    // Unauthenticated POST /api/milestones -> 401
    expect(
      (await request(app).post('/api/milestones').send({ projectId, milestones: [{ title: 'M1', amount: 1000 }] })).status
    ).toBe(401);

    // Freelancer & outsider cannot create milestones -> 403
    for (const auth of [personas.freelancer.auth, personas.arbiter.auth, personas.outsider.auth]) {
      const res = await request(app)
        .post('/api/milestones')
        .set('Authorization', auth)
        .send({ projectId, milestones: [{ title: 'M1', amount: 1000 }] });
      expect(res.status).toBe(403);
    }

    // Client creates two dependent milestones summing to 1000
    const created = await request(app)
      .post('/api/milestones')
      .set('Authorization', personas.client.auth)
      .send({
        projectId,
        milestones: [
          { title: 'Architecture', amount: 400, revision_limit: 1, depends_on: [] },
          { title: 'Implementation', amount: 600, revision_limit: 1, depends_on: [0] },
        ],
      });
    expect(created.status).toBe(201);
    const [m0, m1] = created.body.milestones;

    // Unauthenticated status patch -> 401
    expect((await request(app).patch(`/api/milestones/${m0.id}/status`).send({ status: 'submitted' })).status).toBe(401);

    // Outsider cannot submit or approve -> 403
    expect(
      (
        await request(app)
          .patch(`/api/milestones/${m0.id}/status`)
          .set('Authorization', personas.outsider.auth)
          .send({ status: 'submitted' })
      ).status
    ).toBe(403);

    // Freelancer cannot submit M1 before M0 is approved -> 409
    const earlyM1 = await request(app)
      .patch(`/api/milestones/${m1.id}/status`)
      .set('Authorization', personas.freelancer.auth)
      .send({ status: 'submitted', deliverable_url: 'https://storage.example.com/m1.pdf' });
    expect(earlyM1.status).toBe(409);

    // Freelancer submits M0
    const subM0 = await request(app)
      .patch(`/api/milestones/${m0.id}/status`)
      .set('Authorization', personas.freelancer.auth)
      .send({
        status: 'submitted',
        deliverable_hash: 'sha256-arch-v1',
        deliverable_url: 'https://storage.example.com/arch-v1.pdf',
      });
    expect(subM0.status).toBe(200);
    expect(subM0.body.milestone.status).toBe('submitted');

    // Client requests formal revision on M0
    const revM0 = await request(app)
      .post(`/api/milestones/${m0.id}/request-revision`)
      .set('Authorization', personas.client.auth)
      .send({
        revision_note: 'Add sequence diagram for escrow release',
        revision_attachments: [{ name: 'feedback.pdf', url: 'https://storage.example.com/feedback.pdf' }],
      });
    expect(revM0.status).toBe(200);
    expect(revM0.body.milestone.status).toBe('in_revision');
    expect(revM0.body.milestone.revisions_remaining).toBe(0);

    // Freelancer resubmits M0
    const resubM0 = await request(app)
      .patch(`/api/milestones/${m0.id}/status`)
      .set('Authorization', personas.freelancer.auth)
      .send({ status: 'submitted', deliverable_hash: 'sha256-arch-v2' });
    expect(resubM0.status).toBe(200);

    // Revision budget exhausted -> 409
    const exhausted = await request(app)
      .post(`/api/milestones/${m0.id}/request-revision`)
      .set('Authorization', personas.client.auth)
      .send({ revision_note: 'One more change please' });
    expect(exhausted.status).toBe(409);

    // Client approves M0
    const approvedM0 = await request(app)
      .patch(`/api/milestones/${m0.id}/status`)
      .set('Authorization', personas.client.auth)
      .send({ status: 'approved' });
    expect(approvedM0.status).toBe(200);
    expect(approvedM0.body.milestone.status).toBe('approved');

    // Now Freelancer can submit M1 and Client can approve M1
    const subM1 = await request(app)
      .patch(`/api/milestones/${m1.id}/status`)
      .set('Authorization', personas.freelancer.auth)
      .send({ status: 'submitted', deliverable_hash: 'sha256-impl-v1' });
    expect(subM1.status).toBe(200);

    const approvedM1 = await request(app)
      .patch(`/api/milestones/${m1.id}/status`)
      .set('Authorization', personas.client.auth)
      .send({ status: 'approved' });
    expect(approvedM1.status).toBe(200);

    await notificationQueue.drain();
    const notifTypes = fakeSupabase.table('notifications').map((n) => n.type);
    expect(notifTypes).toEqual(
      expect.arrayContaining(['milestone_submitted', 'revision_requested', 'milestone_approved'])
    );
  });
});
