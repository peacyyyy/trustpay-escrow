import { readFileSync, existsSync } from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import { describe, expect, it, vi } from 'vitest';
import {
  buildSupabaseClientOptions,
  createTimeoutFetch,
  SUPABASE_FETCH_TIMEOUT_MS,
  supabaseClientOptions,
} from '../config/supabase.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const backendRoot = path.resolve(__dirname, '../..');

describe('Server-Side Supabase Client Hardening & Backend Build Metadata (#483)', () => {
  it('configures stateless server-side auth options and omits unused realtime transport', () => {
    expect(supabaseClientOptions.auth).toEqual({
      persistSession: false,
      autoRefreshToken: false,
      detectSessionInUrl: false,
    });
    expect(typeof supabaseClientOptions.global.fetch).toBe('function');
    expect('realtime' in supabaseClientOptions).toBe(false);
    expect(SUPABASE_FETCH_TIMEOUT_MS).toBeGreaterThan(0);
  });

  it('passes an AbortSignal and aborts hung requests after the configured timeout', async () => {
    const mockFetch = vi.fn(
      (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason || new Error('Aborted'));
          });
        })
    ) as unknown as typeof fetch;

    const wrappedFetch = createTimeoutFetch(25, mockFetch);

    await expect(wrappedFetch('https://example.supabase.co/rest/v1/users')).rejects.toThrow(
      /timed out after 25ms/i
    );
    expect(mockFetch).toHaveBeenCalledTimes(1);
    const passedInit = (mockFetch as any).mock.calls[0][1];
    expect(passedInit?.signal).toBeInstanceOf(AbortSignal);
  });

  it('propagates caller-supplied AbortSignal cancellations cleanly', async () => {
    const externalController = new AbortController();
    const mockFetch = vi.fn(
      (_input: Parameters<typeof fetch>[0], init?: Parameters<typeof fetch>[1]) =>
        new Promise<Response>((_resolve, reject) => {
          if (init?.signal?.aborted) {
            reject(init.signal.reason || new Error('Aborted'));
            return;
          }
          init?.signal?.addEventListener('abort', () => {
            reject(init.signal?.reason || new Error('Aborted'));
          });
        })
    ) as unknown as typeof fetch;

    const options = buildSupabaseClientOptions(5_000, mockFetch);
    const promise = options.global.fetch('https://example.supabase.co/rest/v1/projects', {
      signal: externalController.signal,
    });
    externalController.abort(new Error('Caller cancelled'));

    await expect(promise).rejects.toThrow(/Caller cancelled/i);
  });

  it('sets backend/package.json main to dist/server.js and excludes root scratch scripts', () => {
    const pkg = JSON.parse(readFileSync(path.join(backendRoot, 'package.json'), 'utf8'));
    const tsconfig = JSON.parse(readFileSync(path.join(backendRoot, 'tsconfig.json'), 'utf8'));

    expect(pkg.main).toBe('dist/server.js');
    expect(tsconfig.include).toEqual(['src/**/*']);
    expect(tsconfig.exclude).toEqual(
      expect.arrayContaining(['node_modules', 'dist', 'scripts', 'scratch.ts', 'test-supabase.ts'])
    );
    expect(existsSync(path.join(backendRoot, 'scratch.ts'))).toBe(false);
    expect(existsSync(path.join(backendRoot, 'test-supabase.ts'))).toBe(false);
    expect(existsSync(path.join(backendRoot, 'apply-migration.ts'))).toBe(false);
    expect(existsSync(path.join(backendRoot, 'scripts', 'apply-migration.ts'))).toBe(true);
  });
});
