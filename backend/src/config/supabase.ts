import { createClient } from '@supabase/supabase-js';
import { env } from './env.js';

const DEFAULT_SUPABASE_FETCH_TIMEOUT_MS = 10_000;

function parseTimeoutMs(raw: string | undefined): number {
  if (!raw) return DEFAULT_SUPABASE_FETCH_TIMEOUT_MS;
  const parsed = Number.parseInt(raw, 10);
  return Number.isFinite(parsed) && parsed > 0 ? parsed : DEFAULT_SUPABASE_FETCH_TIMEOUT_MS;
}

export const SUPABASE_FETCH_TIMEOUT_MS = parseTimeoutMs(process.env.SUPABASE_FETCH_TIMEOUT_MS);

/**
 * Wraps `fetch` with a bounded per-request AbortController timeout so hung Supabase
 * HTTP requests cannot tie up Express workers indefinitely (#483).
 */
export function createTimeoutFetch(
  timeoutMs: number = SUPABASE_FETCH_TIMEOUT_MS,
  baseFetch: typeof fetch = fetch
): typeof fetch {
  return async (input, init) => {
    const controller = new AbortController();
    const externalSignal = init?.signal;

    const onExternalAbort = () => {
      controller.abort(externalSignal?.reason);
    };

    if (externalSignal) {
      if (externalSignal.aborted) {
        controller.abort(externalSignal.reason);
      } else {
        externalSignal.addEventListener('abort', onExternalAbort, { once: true });
      }
    }

    const timer = setTimeout(() => {
      controller.abort(new Error(`Supabase request timed out after ${timeoutMs}ms`));
    }, timeoutMs);

    if (typeof timer.unref === 'function') {
      timer.unref();
    }

    try {
      return await baseFetch(input, {
        ...init,
        signal: controller.signal,
      });
    } finally {
      clearTimeout(timer);
      if (externalSignal) {
        externalSignal.removeEventListener('abort', onExternalAbort);
      }
    }
  };
}

/**
 * Builds stateless server-side Supabase service_role client options (#483):
 *  - Disables session persistence, background token refresh timers, and URL session detection
 *  - Wraps global fetch with a bounded request timeout
 *  - Omits unused browser/ws Realtime transport configuration
 */
export function buildSupabaseClientOptions(
  timeoutMs: number = SUPABASE_FETCH_TIMEOUT_MS,
  baseFetch: typeof fetch = fetch
) {
  return {
    auth: {
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    },
    global: {
      fetch: createTimeoutFetch(timeoutMs, baseFetch),
    },
  };
}

export const supabaseClientOptions = buildSupabaseClientOptions();

// Initialize the stateless server-side Supabase service_role client
export const supabase = createClient(
  env.supabaseUrl,
  env.supabaseServiceKey,
  supabaseClientOptions
);
