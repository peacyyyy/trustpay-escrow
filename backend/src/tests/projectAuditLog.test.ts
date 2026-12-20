import express from 'express';
import request from 'supertest';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const { findUnique, readAuditLog } = vi.hoisted(() => ({
  findUnique: vi.fn(),
  readAuditLog: vi.fn(),
}));
vi.mock('../config/prisma.js', () => ({ prisma: { project: { findUnique } } }));
vi.mock('../services/auditLog.service.js', () => ({ readAuditLog }));

import { getProjectAuditLog } from '../modules/projects/project.audit.controller.js';

const id = 'b91150ef-79f6-4842-a46c-ddc63f8c138e';
const app = express();
app.get('/api/projects/:id/audit-log', (req, res, next) => {
  const actor = req.get('x-test-wallet');
  return getProjectAuditLog(
    Object.assign(req, actor ? { user: { stellar_address: actor } } : {}),
    res,
    next,
  );
});

describe('project audit access', () => {
  beforeEach(() => {
    findUnique.mockReset().mockResolvedValue({
      id,
      visibility: 'private',
      client: { stellarAddress: 'client-address' },
      freelancer: { stellarAddress: 'freelancer-address' },
      arbiter: { stellarAddress: 'arbiter-address' },
    });
    readAuditLog.mockReset().mockResolvedValue({ entries: [], chainValid: true });
  });

  it('hides the private log from anonymous callers and unrelated wallets', async () => {
    await request(app).get(`/api/projects/${id}/audit-log`).expect(404);
    await request(app).get(`/api/projects/${id}/audit-log`).set('x-test-wallet', 'outsider').expect(404);
    expect(readAuditLog).not.toHaveBeenCalled();
  });

  it('permits the client, freelancer and arbiter to verify a private chain', async () => {
    for (const address of ['client-address', 'freelancer-address', 'arbiter-address']) {
      await request(app).get(`/api/projects/${id}/audit-log`).set('x-test-wallet', address)
        .expect('Cache-Control', 'private, no-store')
        .expect(200, { entries: [], chainValid: true });
    }
  });

  it('allows anonymous verification of public projects', async () => {
    findUnique.mockResolvedValueOnce({ id, visibility: 'public' });
    await request(app).get(`/api/projects/${id}/audit-log`).expect(200, { entries: [], chainValid: true });
  });
});
