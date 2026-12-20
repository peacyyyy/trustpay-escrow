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

describe('Proposals & Counter-Offer Negotiation HTTP Integration Suite (#365)', () => {
  const personas = createPersonas();
  const projectId = 'proj-prop-int';

  beforeEach(() => {
    seedBaseTables(personas, {
      projects: [
        {
          id: projectId,
          title: 'Smart Contract Integration',
          client_id: personas.client.id,
          freelancer_id: null,
          budget: 1000,
          status: 'open',
          project_id_onchain: null,
        },
      ],
      milestones: [
        { id: 'ms-p0', project_id: projectId, milestone_index: 0, title: 'Milestone 1', amount: 500, status: 'pending' },
        { id: 'ms-p1', project_id: projectId, milestone_index: 1, title: 'Milestone 2', amount: 500, status: 'pending' },
      ],
    });
  });

  it('runs proposal submission -> duplicate 409 -> counter-offer -> re-counter -> accept -> lock', async () => {
    // Unauthenticated proposal submission -> 401
    expect(
      (
        await request(app).post('/api/proposals').send({
          project_id: projectId,
          freelancer_address: personas.freelancer.address,
          cover_note: 'I can deliver this in 2 weeks.',
        })
      ).status
    ).toBe(401);

    // Freelancer submits proposal
    const created = await request(app)
      .post('/api/proposals')
      .set('Authorization', personas.freelancer.auth)
      .send({
        project_id: projectId,
        freelancer_address: personas.freelancer.address,
        cover_note: 'Experienced Soroban engineer with audited contracts.',
        portfolio_url: 'https://github.com/stellar-dev',
      });
    expect(created.status).toBe(201);
    const proposalId = created.body.proposal.id;

    // Duplicate proposal -> 409 Conflict
    const dup = await request(app)
      .post('/api/proposals')
      .set('Authorization', personas.freelancer.auth)
      .send({
        project_id: projectId,
        freelancer_address: personas.freelancer.address,
        cover_note: 'Submitting again by mistake.',
      });
    expect(dup.status).toBe(409);

    // Outsider cannot counter-offer -> 403
    const outsiderCounter = await request(app)
      .patch(`/api/proposals/${proposalId}/counter-offer`)
      .set('Authorization', personas.outsider.auth)
      .send({
        action: 'counter',
        milestones: [{ milestone_index: 0, amount: 600 }],
      });
    expect(outsiderCounter.status).toBe(403);

    // Freelancer sends counter-offer
    const fCounter = await request(app)
      .patch(`/api/proposals/${proposalId}/counter-offer`)
      .set('Authorization', personas.freelancer.auth)
      .send({
        action: 'counter',
        milestones: [
          { milestone_index: 0, title: 'Design & Spec', amount: 550.25 },
          { milestone_index: 1, title: 'Contract & Tests', amount: 649.75 },
        ],
        note: 'Includes comprehensive fuzz tests',
      });
    expect(fCounter.status).toBe(200);
    expect(fCounter.body.proposal.counter_offer.total).toBe(1200);

    // Freelancer cannot accept own counter-offer -> 403
    const selfAccept = await request(app)
      .patch(`/api/proposals/${proposalId}/counter-offer`)
      .set('Authorization', personas.freelancer.auth)
      .send({ action: 'accept' });
    expect(selfAccept.status).toBe(403);

    // Client accepts counter-offer -> locks revised budget & milestones
    const accepted = await request(app)
      .patch(`/api/proposals/${proposalId}/counter-offer`)
      .set('Authorization', personas.client.auth)
      .send({ action: 'accept' });
    expect(accepted.status).toBe(200);
    expect(accepted.body.proposal.status).toBe('accepted');

    const updatedProject = fakeSupabase.row('projects', projectId)!;
    expect(updatedProject.budget).toBe(1200);
    expect(updatedProject.status).toBe('in_progress');
    expect(updatedProject.freelancer_id).toBe(personas.freelancer.id);

    // Re-countering after acceptance -> 409
    const postAccept = await request(app)
      .patch(`/api/proposals/${proposalId}/counter-offer`)
      .set('Authorization', personas.freelancer.auth)
      .send({ action: 'counter', milestones: [{ milestone_index: 0, amount: 1500 }] });
    expect(postAccept.status).toBe(409);

    // Listing proposals by project & freelancer works
    const byProject = await request(app).get(`/api/proposals/project/${projectId}`);
    expect(byProject.status).toBe(200);
    expect(byProject.body.proposals).toHaveLength(1);

    const byFreelancer = await request(app).get(`/api/proposals/freelancer/${personas.freelancer.address}`);
    expect(byFreelancer.status).toBe(200);
    expect(byFreelancer.body.proposals).toHaveLength(1);

    await notificationQueue.drain();
    const types = fakeSupabase.table('notifications').map((n) => n.type);
    expect(types).toEqual(expect.arrayContaining(['counter_offer_received', 'counter_offer_accepted']));
  });
});
