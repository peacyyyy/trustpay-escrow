import request from 'supertest';
import { describe, expect, it, vi } from 'vitest';
import { app } from '../app.js';

vi.mock('../modules/analytics/analytics.routes.js', async () => {
  const { Router } = await import('express');
  const router = Router();
  router.get('/async-failure', async () => {
    await Promise.resolve();
    throw new Error('Async route failure');
  });
  return { default: router };
});

describe('API error handling', () => {
  it('returns promptly through the JSON error middleware after an async rejection', async () => {
    const response = await request(app)
      .get('/api/analytics/async-failure')
      .timeout({ deadline: 2_000 })
      .expect('Content-Type', /json/)
      .expect(500);

    expect(response.body).toMatchObject({ error: 'Async route failure' });
  });

  it('responds to unmatched API routes with structured JSON', async () => {
    const response = await request(app).get('/api/nonexistent').expect(404);
    expect(response.body).toEqual({ error: 'Route not found' });
  });
});
