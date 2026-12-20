import { describe, expect, it } from 'vitest';
import { act, renderHook } from '@testing-library/react';
import { useSorobanPreflightInspector } from './useSorobanPreflightInspector';
import type { SorobanResourceFootprint } from '@/lib/soroban';

const tx = { contractAddress: 'CABC', functionName: 'approve_milestone', args: [], description: 'Approve milestone #1' };
const footprint = { cpuInstructions: 1, memoryBytes: 2, rentBytes: 3 } as unknown as SorobanResourceFootprint;

describe('useSorobanPreflightInspector', () => {
  it('resolves with the footprint when the user proceeds', async () => {
    const { result } = renderHook(() => useSorobanPreflightInspector());
    let pending!: Promise<SorobanResourceFootprint | null>;
    act(() => {
      pending = result.current.runPreflightInspection(tx);
    });
    expect(result.current.inspectorTransaction).toEqual(tx);

    act(() => result.current.handleInspectorProceed(footprint));
    await expect(pending).resolves.toBe(footprint);
    expect(result.current.inspectorTransaction).toBeNull();
  });

  it('resolves null when the user closes the inspector', async () => {
    const { result } = renderHook(() => useSorobanPreflightInspector());
    let pending!: Promise<SorobanResourceFootprint | null>;
    act(() => {
      pending = result.current.runPreflightInspection(tx);
    });

    act(() => result.current.handleInspectorClose());
    await expect(pending).resolves.toBeNull();
    expect(result.current.inspectorTransaction).toBeNull();
  });

  it('cancels a pending inspection when a newer one opens', async () => {
    const { result } = renderHook(() => useSorobanPreflightInspector());
    let first!: Promise<SorobanResourceFootprint | null>;
    act(() => {
      first = result.current.runPreflightInspection(tx);
    });
    act(() => {
      void result.current.runPreflightInspection({ ...tx, functionName: 'raise_dispute' });
    });
    await expect(first).resolves.toBeNull();
    expect(result.current.inspectorTransaction?.functionName).toBe('raise_dispute');
  });
});
