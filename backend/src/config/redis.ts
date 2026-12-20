import { Redis, type RedisOptions } from 'ioredis';
import { env } from './env.js';
import { logger } from '../shared/utils/logger.js';

export const REDIS_RETRY_BASE_MS = 500;
export const REDIS_RETRY_MAX_BASE_MS = 30_000;
export const REDIS_RETRY_MAX_JITTER_MS = 1_000;

/**
 * Computes a capped exponential backoff delay with random jitter for ioredis reconnection (#481).
 * Never returns `null`, ensuring transient Redis outages self-heal without a process restart.
 */
export function redisRetryStrategy(times: number, randomFn: () => number = Math.random): number {
  const attempt = Math.max(1, Math.floor(Number.isFinite(times) ? times : 1));
  const baseDelay = Math.min(
    REDIS_RETRY_BASE_MS * Math.pow(2, attempt),
    REDIS_RETRY_MAX_BASE_MS
  );
  const rawRandom = randomFn();
  const clampedRandom = Math.max(0, Math.min(1, Number.isFinite(rawRandom) ? rawRandom : 0));
  const jitter = Math.floor(clampedRandom * REDIS_RETRY_MAX_JITTER_MS);
  return baseDelay + jitter;
}

/**
 * Shared ioredis client configuration:
 *  - `enableOfflineQueue: false` so requests immediately fast-bypass cache while reconnecting
 *  - `retryStrategy` with capped 30s exponential backoff + jitter (never permanently cuts off)
 */
export function buildRedisOptions(): RedisOptions {
  return {
    lazyConnect: true,
    enableOfflineQueue: false,
    maxRetriesPerRequest: 2,
    retryStrategy: (times: number) => redisRetryStrategy(times),
  };
}

export type RedisConnectionState = 'idle' | 'connected' | 'degraded';

export interface RedisConnectionLogger {
  info: (message: string) => unknown;
  warn: (message: string) => unknown;
}

export interface RedisLogThrottler {
  getState: () => RedisConnectionState;
  getSuppressedErrorCount: () => number;
  onConnect: () => void;
  onReady: () => void;
  onError: (err: { message?: string } | string) => void;
  onClose: () => void;
}

/**
 * Deduplicates repetitive connection-error warning logs during extended Redis outages (#481).
 * Logs state transitions (`connected -> degraded` / `idle -> degraded`) once per outage window
 * and reports recovery when the client becomes `ready` again.
 */
export function createRedisLogThrottler(
  label = 'Redis',
  log: RedisConnectionLogger = logger
): RedisLogThrottler {
  let state: RedisConnectionState = 'idle';
  let suppressedErrorCount = 0;

  return {
    getState: () => state,
    getSuppressedErrorCount: () => suppressedErrorCount,

    onConnect() {
      if (state === 'idle') {
        log.info(`[${label}] Connected to Redis server`);
      }
    },

    onReady() {
      if (state === 'degraded') {
        const suffix =
          suppressedErrorCount > 0
            ? ` (recovered after ${suppressedErrorCount} suppressed error event(s))`
            : ' (recovered)';
        log.info(`[${label}] Reconnected and ready to process requests${suffix}`);
      } else if (state === 'idle') {
        log.info(`[${label}] Redis client is ready to process requests`);
      }
      state = 'connected';
      suppressedErrorCount = 0;
    },

    onError(err) {
      const message = typeof err === 'string' ? err : err?.message || 'Unknown Redis error';
      if (state !== 'degraded') {
        state = 'degraded';
        suppressedErrorCount = 0;
        log.warn(
          `[${label}] Connection degraded (${message}). Operating in fast cache-bypass mode while retrying with exponential backoff.`
        );
      } else {
        suppressedErrorCount += 1;
      }
    },

    onClose() {
      if (state === 'connected') {
        state = 'degraded';
        suppressedErrorCount = 0;
        log.warn(`[${label}] Connection closed. Entering cache-bypass mode while reconnecting.`);
      }
    },
  };
}

let client: Redis | null = null;
let isConnected = false;

if (env.redisUrl) {
  try {
    const throttler = createRedisLogThrottler('Redis');
    client = new Redis(env.redisUrl, buildRedisOptions());

    client.on('connect', () => {
      throttler.onConnect();
    });

    client.on('ready', () => {
      isConnected = true;
      throttler.onReady();
    });

    client.on('error', (err) => {
      isConnected = false;
      throttler.onError(err);
    });

    client.on('close', () => {
      isConnected = false;
      throttler.onClose();
    });

    // Attempt initial connect asynchronously
    client.connect().catch((err) => {
      isConnected = false;
      throttler.onError(err);
    });
  } catch (error: any) {
    logger.warn(`[Redis] Failed to initialize Redis client: ${error.message}`);
  }
} else {
  logger.info('[Redis] No REDIS_URL provided. In-memory cache bypass enabled.');
}

// KEYS[1] = key, ARGV[1] = new value, ARGV[2..n] = accepted current values.
// Returns {1, previous} on swap, {0, current-or-empty-string} otherwise. Preserves the key's TTL.
const COMPARE_AND_SWAP_SCRIPT = `
local current = redis.call('GET', KEYS[1])
if not current then return {0, ''} end
for i = 2, #ARGV do
  if current == ARGV[i] then
    local ttl = redis.call('PTTL', KEYS[1])
    if ttl > 0 then
      redis.call('SET', KEYS[1], ARGV[1], 'PX', ttl)
    else
      redis.call('SET', KEYS[1], ARGV[1])
    end
    return {1, current}
  end
end
return {0, current}
`;

// Atomically gets and deletes a key (single-use ticket redemption compatible with all Redis versions).
const GET_AND_DELETE_SCRIPT = `
local val = redis.call('GET', KEYS[1])
if val then
  redis.call('DEL', KEYS[1])
end
return val
`;

export const redisCache = {
  isReady(): boolean {
    return isConnected && client !== null && client.status === 'ready';
  },

  async get(key: string): Promise<string | null> {
    if (!this.isReady() || !client) return null;
    try {
      return await client.get(key);
    } catch (err: any) {
      logger.warn(`[Redis] GET error for key ${key}: ${err.message}`);
      return null;
    }
  },

  async set(key: string, value: string, ttlSeconds?: number): Promise<void> {
    if (!this.isReady() || !client) return;
    try {
      if (ttlSeconds && ttlSeconds > 0) {
        await client.set(key, value, 'EX', ttlSeconds);
      } else {
        await client.set(key, value);
      }
    } catch (err: any) {
      logger.warn(`[Redis] SET error for key ${key}: ${err.message}`);
    }
  },

  async del(key: string | string[]): Promise<void> {
    if (!this.isReady() || !client) return;
    try {
      const keys = Array.isArray(key) ? key : [key];
      if (keys.length > 0) {
        await client.del(...keys);
      }
    } catch (err: any) {
      logger.warn(`[Redis] DEL error: ${err.message}`);
    }
  },

  async delByPattern(pattern: string): Promise<void> {
    if (!this.isReady() || !client) return;
    try {
      const stream = client.scanStream({
        match: pattern,
        count: 100,
      });

      const keysToDelete: string[] = [];
      await new Promise<void>((resolve, reject) => {
        stream.on('data', (resultKeys: string[]) => {
          keysToDelete.push(...resultKeys);
        });
        stream.on('error', reject);
        stream.on('end', async () => {
          try {
            if (keysToDelete.length > 0 && client) {
              await client.del(...keysToDelete);
              logger.debug(`[Redis] Invalidated ${keysToDelete.length} keys matching pattern: ${pattern}`);
            }
            resolve();
          } catch (error) {
            reject(error);
          }
        });
      });
    } catch (err: any) {
      logger.warn(`[Redis] delByPattern error for pattern ${pattern}: ${err.message}`);
    }
  },

  /**
   * Atomically moves `key` to `toValue` if its current value is one of `fromValues`, keeping the
   * remaining TTL. Runs as a single Lua script so concurrent callers cannot both succeed.
   *
   * Returns `{ swapped, previous }` (previous is null when the key does not exist), or `undefined`
   * when Redis is unavailable so callers can fall back to another store.
   */
  async compareAndSwap(
    key: string,
    fromValues: string[],
    toValue: string
  ): Promise<{ swapped: boolean; previous: string | null } | undefined> {
    if (!this.isReady() || !client) return undefined;
    try {
      const result = (await client.eval(
        COMPARE_AND_SWAP_SCRIPT,
        1,
        key,
        toValue,
        ...fromValues
      )) as [number, string];
      const [swapped, previous] = result;
      return { swapped: swapped === 1, previous: previous === '' ? null : previous };
    } catch (err: any) {
      logger.warn(`[Redis] compareAndSwap error for key ${key}: ${err.message}`);
      return undefined;
    }
  },

  /**
   * Atomically fetches and deletes `key` in a single Lua script so single-use tickets
   * cannot be redeemed twice concurrently. Returns `undefined` if Redis is unavailable.
   */
  async getAndDelete(key: string): Promise<string | null | undefined> {
    if (!this.isReady() || !client) return undefined;
    try {
      const result = await client.eval(GET_AND_DELETE_SCRIPT, 1, key);
      return result === null || result === undefined ? null : String(result);
    } catch (err: any) {
      logger.warn(`[Redis] getAndDelete error for key ${key}: ${err.message}`);
      return undefined;
    }
  },

  /**
   * Publishes a message to a Redis Pub/Sub channel when connected.
   */
  async publish(channel: string, message: string): Promise<number> {
    if (!this.isReady() || !client) return 0;
    try {
      return await client.publish(channel, message);
    } catch (err: any) {
      logger.warn(`[Redis] PUBLISH error on channel ${channel}: ${err.message}`);
      return 0;
    }
  },

  /**
   * Creates a dedicated Redis connection for Pub/Sub subscriptions.
   * Returns null when REDIS_URL is not configured.
   */
  createSubscriberClient(): Redis | null {
    if (!env.redisUrl) return null;
    try {
      const subThrottler = createRedisLogThrottler('Redis:Sub');
      const sub = new Redis(env.redisUrl, buildRedisOptions());
      sub.on('connect', () => subThrottler.onConnect());
      sub.on('ready', () => subThrottler.onReady());
      sub.on('error', (err) => subThrottler.onError(err));
      sub.on('close', () => subThrottler.onClose());
      return sub;
    } catch (err: any) {
      logger.warn(`[Redis:Sub] Failed to create subscriber client: ${err.message}`);
      return null;
    }
  },

  getClient(): Redis | null {
    return client;
  },

  async disconnect(): Promise<void> {
    if (client) {
      try {
        await client.quit();
      } catch {
        client.disconnect();
      }
    }
  },
};
