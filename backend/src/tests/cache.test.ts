import { describe, it, expect, vi } from 'vitest';
import express from 'express';
import request from 'supertest';
import { cacheMiddleware, invalidateCache } from '../shared/middleware/cache.js';
import {
  buildRedisOptions,
  createRedisLogThrottler,
  REDIS_RETRY_MAX_BASE_MS,
  REDIS_RETRY_MAX_JITTER_MS,
  redisCache,
  redisRetryStrategy,
} from '../config/redis.js';

describe('Redis Cache Middleware & Invalidation', () => {
  it('bypasses caching when Redis is not connected', async () => {
    const testApp = express();
    testApp.get('/test-route', cacheMiddleware(30), (req, res) => {
      res.json({ data: 'fresh-data', timestamp: Date.now() });
    });

    const res = await request(testApp).get('/test-route');
    expect(res.status).toBe(200);
    expect(res.headers['x-cache']).toBe('BYPASS');
    expect(res.body.data).toBe('fresh-data');
  });

  it('serves cached payload and returns X-Cache: HIT when cache is populated', async () => {
    const testApp = express();
    testApp.get('/cached-route', cacheMiddleware(30), (req, res) => {
      res.json({ message: 'original' });
    });

    // Mock redisCache methods
    const mockData = JSON.stringify({ message: 'from-cache' });
    vi.spyOn(redisCache, 'isReady').mockReturnValue(true);
    vi.spyOn(redisCache, 'get').mockResolvedValue(mockData);

    const res = await request(testApp).get('/cached-route');
    expect(res.status).toBe(200);
    expect(res.headers['x-cache']).toBe('HIT');
    expect(res.body.message).toBe('from-cache');

    vi.restoreAllMocks();
  });

  it('safely handles invalidateCache without crashing when offline', async () => {
    await expect(invalidateCache(['cache:/api/projects*'])).resolves.not.toThrow();
  });
});

describe('Redis Reconnection Backoff, Offline Fast-Bypass & Log Throttling (#481)', () => {
  it('retryStrategy(1..20) never returns null and stays bounded < 35s with exponential backoff + jitter', () => {
    const deterministicDelays: number[] = [];

    for (let attempt = 1; attempt <= 20; attempt++) {
      const noJitter = redisRetryStrategy(attempt, () => 0);
      const maxJitter = redisRetryStrategy(attempt, () => 0.9999);
      const defaultJitter = redisRetryStrategy(attempt);

      expect(typeof noJitter).toBe('number');
      expect(Number.isFinite(noJitter)).toBe(true);
      expect(noJitter).toBeGreaterThan(0);
      expect(noJitter).toBeLessThanOrEqual(REDIS_RETRY_MAX_BASE_MS);

      expect(maxJitter).toBeGreaterThanOrEqual(noJitter);
      expect(maxJitter).toBeLessThan(35_000);
      expect(maxJitter).toBeLessThanOrEqual(REDIS_RETRY_MAX_BASE_MS + REDIS_RETRY_MAX_JITTER_MS);

      expect(defaultJitter).toBeGreaterThan(0);
      expect(defaultJitter).toBeLessThan(35_000);

      deterministicDelays.push(noJitter);
    }

    // Exponential growth on early attempts before hitting the 30s cap
    expect(deterministicDelays[0]).toBe(1000);
    expect(deterministicDelays[1]).toBe(2000);
    expect(deterministicDelays[2]).toBe(4000);
    expect(deterministicDelays[3]).toBe(8000);
    expect(deterministicDelays[4]).toBe(16000);
    expect(deterministicDelays[5]).toBe(30_000);
    expect(deterministicDelays[19]).toBe(30_000);
  });

  it('configures enableOfflineQueue: false and non-terminal retryStrategy on client options', () => {
    const options = buildRedisOptions();
    expect(options.enableOfflineQueue).toBe(false);
    expect(options.lazyConnect).toBe(true);
    expect(typeof options.retryStrategy).toBe('function');

    for (let attempt = 1; attempt <= 20; attempt++) {
      const delay = options.retryStrategy!(attempt);
      expect(typeof delay).toBe('number');
      expect(delay as number).toBeGreaterThan(0);
      expect(delay as number).toBeLessThan(35_000);
    }
  });

  it('deduplicates repetitive ECONNREFUSED warnings during a single outage window and logs recovery', () => {
    const mockLog = {
      info: vi.fn(),
      warn: vi.fn(),
    };
    const throttler = createRedisLogThrottler('Redis', mockLog);

    throttler.onReady();
    expect(throttler.getState()).toBe('connected');
    expect(mockLog.info).toHaveBeenCalledTimes(1);

    // 10 repeated ECONNREFUSED errors in the same outage window -> only 1 warning
    for (let i = 0; i < 10; i++) {
      throttler.onError(new Error('connect ECONNREFUSED 127.0.0.1:6379'));
    }
    expect(throttler.getState()).toBe('degraded');
    expect(mockLog.warn).toHaveBeenCalledTimes(1);
    expect(throttler.getSuppressedErrorCount()).toBe(9);

    // Close events while already degraded must not spam logs either
    throttler.onClose();
    expect(mockLog.warn).toHaveBeenCalledTimes(1);

    // Recovery logs once and resets suppression counter
    throttler.onReady();
    expect(throttler.getState()).toBe('connected');
    expect(throttler.getSuppressedErrorCount()).toBe(0);
    expect(mockLog.info).toHaveBeenCalledTimes(2);
    expect(mockLog.info).toHaveBeenLastCalledWith(expect.stringContaining('9 suppressed error'));

    // A subsequent new outage logs a fresh warning once
    throttler.onError(new Error('connect ECONNREFUSED 127.0.0.1:6379'));
    throttler.onError(new Error('connect ECONNREFUSED 127.0.0.1:6379'));
    expect(mockLog.warn).toHaveBeenCalledTimes(2);
  });

  it('fast-bypasses cache operations immediately when disconnected', async () => {
    vi.spyOn(redisCache, 'isReady').mockReturnValue(false);

    const start = performance.now();
    const got = await redisCache.get('cache:/api/projects');
    await redisCache.set('cache:/api/projects', '{"ok":true}', 30);
    await redisCache.del('cache:/api/projects');
    const cas = await redisCache.compareAndSwap('k', ['a'], 'b');
    const gad = await redisCache.getAndDelete('ticket');
    const elapsedMs = performance.now() - start;

    expect(got).toBeNull();
    expect(cas).toBeUndefined();
    expect(gad).toBeUndefined();
    expect(elapsedMs).toBeLessThan(50);

    vi.restoreAllMocks();
  });
});
