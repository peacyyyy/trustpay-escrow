import express from 'express';
import cookieParser from 'cookie-parser';
import jwt from 'jsonwebtoken';
import request from 'supertest';
import { describe, expect, it } from 'vitest';
import { Keypair } from '@stellar/stellar-sdk';
import { createCsrfProtection, normalizeOrigin } from '../shared/middleware/csrf.js';
import { authenticate } from '../shared/middleware/auth.js';
import { env } from '../config/env.js';
import { app } from '../app.js';

function signSessionToken(address = Keypair.random().publicKey()): string {
  return jwt.sign(
    {
      sub: address,
      stellar_address: address,
      role: 'client',
      is_client: true,
      is_freelancer: true,
    },
    env.jwtSecret,
    { expiresIn: '1h' }
  );
}

function buildCsrfTestApp(allowedOrigins = ['http://localhost:3000', 'https://app.trustpay.xyz']) {
  const testApp = express();
  testApp.use(cookieParser());
  testApp.use(express.json());
  testApp.use(express.urlencoded({ extended: true }));
  testApp.use(createCsrfProtection({ allowedOrigins }));

  testApp.get('/api/resource', authenticate, (_req, res) => res.status(200).json({ ok: true }));
  testApp.post('/api/resource', authenticate, (_req, res) => res.status(201).json({ ok: true }));
  testApp.patch('/api/resource/:id', authenticate, (_req, res) => res.status(200).json({ ok: true }));
  testApp.put('/api/resource/:id', authenticate, (_req, res) => res.status(200).json({ ok: true }));
  testApp.delete('/api/resource/:id', authenticate, (_req, res) => res.status(200).json({ ok: true }));

  return testApp;
}

describe('CSRF Origin & Double-Submit Protection (#480)', () => {
  const token = signSessionToken();

  it('normalizes valid HTTP(S) origins and rejects malformed or null origins', () => {
    expect(normalizeOrigin('https://app.trustpay.xyz/dashboard?tab=1')).toBe('https://app.trustpay.xyz');
    expect(normalizeOrigin('http://localhost:3000/')).toBe('http://localhost:3000');
    expect(normalizeOrigin('null')).toBeNull();
    expect(normalizeOrigin('javascript:alert(1)')).toBeNull();
    expect(normalizeOrigin('not-a-url')).toBeNull();
    expect(normalizeOrigin(undefined)).toBeNull();
  });

  it('blocks cookie-authenticated POST/PATCH/PUT/DELETE from untrusted Origin with 403', async () => {
    const testApp = buildCsrfTestApp();

    const postRes = await request(testApp)
      .post('/api/resource')
      .set('Cookie', `token=${token}`)
      .set('Origin', 'https://evil.example')
      .set('Content-Type', 'application/json')
      .send({ action: 'steal' });
    expect(postRes.status).toBe(403);
    expect(postRes.body.error).toBe('CSRF validation failed');

    const patchRes = await request(testApp)
      .patch('/api/resource/123')
      .set('Cookie', `token=${token}`)
      .set('Origin', 'https://evil.example')
      .set('Content-Type', 'application/json')
      .send({ status: 'approved' });
    expect(patchRes.status).toBe(403);
    expect(patchRes.body.error).toBe('CSRF validation failed');

    const putRes = await request(testApp)
      .put('/api/resource/123')
      .set('Cookie', `trustpay_session=${token}`)
      .set('Origin', 'https://evil.example')
      .set('Content-Type', 'application/json')
      .send({ enabled: false });
    expect(putRes.status).toBe(403);
    expect(putRes.body.error).toBe('CSRF validation failed');

    const deleteRes = await request(testApp)
      .delete('/api/resource/123')
      .set('Cookie', `token=${token}`)
      .set('Origin', 'https://evil.example')
      .set('X-Requested-With', 'XMLHttpRequest');
    expect(deleteRes.status).toBe(403);
    expect(deleteRes.body.error).toBe('CSRF validation failed');
  });

  it('blocks cookie-authenticated POST when Origin and Referer are both missing or Origin is null', async () => {
    const testApp = buildCsrfTestApp();

    const missingOrigin = await request(testApp)
      .post('/api/resource')
      .set('Cookie', `token=${token}`)
      .set('Content-Type', 'application/json')
      .send({ title: 'no origin' });
    expect(missingOrigin.status).toBe(403);
    expect(missingOrigin.body.error).toBe('CSRF validation failed');

    const nullOrigin = await request(testApp)
      .post('/api/resource')
      .set('Cookie', `token=${token}`)
      .set('Origin', 'null')
      .set('Referer', 'http://localhost:3000/projects')
      .set('Content-Type', 'application/json')
      .send({ title: 'sandboxed iframe' });
    expect(nullOrigin.status).toBe(403);
    expect(nullOrigin.body.error).toBe('CSRF validation failed');
  });

  it('blocks cookie-authenticated form POST even from trusted Origin without JSON or CSRF header', async () => {
    const testApp = buildCsrfTestApp();

    const res = await request(testApp)
      .post('/api/resource')
      .set('Cookie', `token=${token}`)
      .set('Origin', 'http://localhost:3000')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .send('title=form-submit');

    expect(res.status).toBe(403);
    expect(res.body.error).toBe('CSRF validation failed');
  });

  it('allows cookie-authenticated JSON requests from trusted CORS_ORIGINS', async () => {
    const testApp = buildCsrfTestApp();

    const postRes = await request(testApp)
      .post('/api/resource')
      .set('Cookie', `token=${token}`)
      .set('Origin', 'http://localhost:3000')
      .set('Content-Type', 'application/json')
      .send({ title: 'valid' });
    expect(postRes.status).toBe(201);
    expect(postRes.body).toEqual({ ok: true });

    const refererRes = await request(testApp)
      .patch('/api/resource/42')
      .set('Cookie', `token=${token}`)
      .set('Referer', 'https://app.trustpay.xyz/projects/42')
      .set('Content-Type', 'application/json; charset=utf-8')
      .send({ status: 'in_progress' });
    expect(refererRes.status).toBe(200);
    expect(refererRes.body).toEqual({ ok: true });
  });

  it('allows cookie-authenticated mutating requests with X-Requested-With or valid double-submit X-CSRF-Token', async () => {
    const testApp = buildCsrfTestApp();

    const xhrRes = await request(testApp)
      .delete('/api/resource/99')
      .set('Cookie', `token=${token}`)
      .set('Origin', 'http://localhost:3000')
      .set('X-Requested-With', 'XMLHttpRequest');
    expect(xhrRes.status).toBe(200);

    const doubleSubmitRes = await request(testApp)
      .post('/api/resource')
      .set('Cookie', `token=${token}; csrf_token=secret-csrf-value`)
      .set('Origin', 'http://localhost:3000')
      .set('Content-Type', 'application/x-www-form-urlencoded')
      .set('X-CSRF-Token', 'secret-csrf-value')
      .send('title=ok');
    expect(doubleSubmitRes.status).toBe(201);

    const mismatchRes = await request(testApp)
      .post('/api/resource')
      .set('Cookie', `token=${token}; csrf_token=secret-csrf-value`)
      .set('Origin', 'http://localhost:3000')
      .set('Content-Type', 'application/json')
      .set('X-CSRF-Token', 'wrong-value')
      .send({ title: 'mismatch' });
    expect(mismatchRes.status).toBe(403);
    expect(mismatchRes.body.error).toBe('CSRF validation failed');
  });

  it('allows safe GET requests with session cookies and explicit Authorization: Bearer API clients', async () => {
    const testApp = buildCsrfTestApp();

    const getRes = await request(testApp)
      .get('/api/resource')
      .set('Cookie', `token=${token}`)
      .set('Origin', 'https://evil.example');
    expect(getRes.status).toBe(200);

    const bearerRes = await request(testApp)
      .post('/api/resource')
      .set('Authorization', `Bearer ${token}`)
      .set('Content-Type', 'application/json')
      .send({ title: 'api-client' });
    expect(bearerRes.status).toBe(201);
  });

  it('enforces CSRF protection on the mounted Express app', async () => {
    const blocked = await request(app)
      .post('/api/auth/sse-ticket')
      .set('Cookie', `token=${token}`)
      .set('Origin', 'https://evil.example')
      .set('Content-Type', 'application/json')
      .send({});
    expect(blocked.status).toBe(403);
    expect(blocked.body.error).toBe('CSRF validation failed');

    const allowed = await request(app)
      .post('/api/auth/sse-ticket')
      .set('Cookie', `token=${token}`)
      .set('Origin', 'http://localhost:3000')
      .set('Content-Type', 'application/json')
      .send({});
    expect(allowed.status).toBe(200);
    expect(allowed.body).toHaveProperty('ticket');
  });
});
