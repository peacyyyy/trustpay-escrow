import { describe, expect, it } from 'vitest';
import { applyOnchainPatch, reconnectDelayMs } from './useProjectRealtimeSync';
import type { Project } from '@/types';

const baseProject = {
  id: 'p1',
  title: 'Demo',
  description: '',
  category: 'Development',
  budget: 100,
  status: 'in_progress',
  milestones: [
    { id: 'm0', milestone_index: 0, title: 'One', amount: 50, status: 'submitted' },
    { id: 'm1', milestone_index: 1, title: 'Two', amount: 50, status: 'pending', revisions_remaining: 2 },
  ],
} as Project;

describe('applyOnchainPatch', () => {
  it('marks only the targeted milestone approved for milestone.approved', () => {
    const next = applyOnchainPatch(baseProject, { topic: 'milestone.approved', milestoneIndex: 0, status: 'approved', ledger: 12 });
    expect(next.milestones?.[0].status).toBe('approved');
    expect(next.milestones?.[1].status).toBe('pending');
    expect(baseProject.milestones?.[0].status).toBe('submitted');
  });

  it('patches auto_release_at and revisions_remaining', () => {
    const submitted = applyOnchainPatch(baseProject, {
      topic: 'milestone.submitted',
      milestoneIndex: 1,
      status: 'submitted',
      autoReleaseAt: '2026-12-31T00:00:00.000Z',
    });
    expect(submitted.milestones?.[1].auto_release_at).toBe('2026-12-31T00:00:00.000Z');
    const revised = applyOnchainPatch(submitted, {
      topic: 'milestone.revision',
      milestoneIndex: 1,
      status: 'in_revision',
      revisionsRemaining: 1,
    });
    expect(revised.milestones?.[1].status).toBe('in_revision');
    expect(revised.milestones?.[1].revisions_remaining).toBe(1);
  });

  it('updates the project status for project.disputed', () => {
    const next = applyOnchainPatch(baseProject, { topic: 'project.disputed', status: 'disputed' });
    expect(next.status).toBe('disputed');
    expect(next.milestones).toEqual(baseProject.milestones);
  });
});

describe('reconnectDelayMs', () => {
  it('grows exponentially with jitter and caps at 30s', () => {
    expect(reconnectDelayMs(0, 1)).toBe(1000);
    expect(reconnectDelayMs(0, 0)).toBe(500);
    expect(reconnectDelayMs(3, 1)).toBe(8000);
    expect(reconnectDelayMs(20, 1)).toBe(30000);
  });
});
