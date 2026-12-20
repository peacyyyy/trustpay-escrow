'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import type { xdr } from '@stellar/stellar-sdk';
import type { SorobanResourceFootprint } from '@/lib/soroban';

export interface PreflightTransaction {
  contractAddress: string;
  functionName: string;
  args: xdr.ScVal[];
  description: string;
}

/**
 * Shared state for `SorobanResourceInspectorModal` pre-flight simulation.
 *
 * `runPreflightInspection(tx)` opens the modal and resolves with the resource footprint when the
 * user chooses "Proceed to Signing", or `null` when they cancel / close it. Callers must abort
 * before opening the wallet whenever it resolves `null`.
 *
 * Usage: spread `inspectorTransaction`, `handleInspectorClose` and `handleInspectorProceed` onto
 * the modal as `transaction`, `onClose` and `onProceed`.
 */
export function useSorobanPreflightInspector() {
  const [inspectorTransaction, setInspectorTransaction] = useState<PreflightTransaction | null>(null);
  const resolver = useRef<((fp: SorobanResourceFootprint | null) => void) | null>(null);

  const settle = useCallback((fp: SorobanResourceFootprint | null) => {
    setInspectorTransaction(null);
    const resolve = resolver.current;
    resolver.current = null;
    resolve?.(fp);
  }, []);

  const runPreflightInspection = useCallback(
    (tx: PreflightTransaction): Promise<SorobanResourceFootprint | null> =>
      new Promise((resolve) => {
        // A newer inspection supersedes a pending one, which counts as cancelled.
        resolver.current?.(null);
        resolver.current = resolve;
        setInspectorTransaction(tx);
      }),
    [],
  );

  const handleInspectorClose = useCallback(() => settle(null), [settle]);
  const handleInspectorProceed = useCallback((fp: SorobanResourceFootprint) => settle(fp), [settle]);

  // Never leave a caller awaiting forever after unmount.
  useEffect(
    () => () => {
      resolver.current?.(null);
      resolver.current = null;
    },
    [],
  );

  return { inspectorTransaction, runPreflightInspection, handleInspectorClose, handleInspectorProceed };
}
