'use client';

import { useEffect, useRef } from 'react';
import { toast } from 'sonner';
import { createAuthenticatedEventSource } from '@/lib/api';
import type { Milestone, Project } from '@/types';

/** Shape of the `onchain_event` frames broadcast by the backend indexer. */
export interface OnchainEventPayload {
  topic?: string;
  status?: string;
  milestoneIndex?: number;
  autoReleaseAt?: string;
  revisionsRemaining?: number;
  ledger?: number;
}

/**
 * Patches a project with an `onchain_event` payload in place: project status, and for milestone
 * topics the milestone status, `auto_release_at` and `revisions_remaining`.
 */
export function applyOnchainPatch(project: Project, payload: OnchainEventPayload): Project {
  const next: Project = { ...project };
  const topic = payload.topic ?? '';

  if (topic.startsWith('milestone.') && typeof payload.milestoneIndex === 'number') {
    next.milestones = (project.milestones ?? []).map((m) => {
      if (m.milestone_index !== payload.milestoneIndex) return m;
      const patched: Milestone = { ...m };
      if (payload.status) patched.status = payload.status as Milestone['status'];
      if (payload.autoReleaseAt) patched.auto_release_at = payload.autoReleaseAt;
      if (typeof payload.revisionsRemaining === 'number') {
        patched.revisions_remaining = payload.revisionsRemaining;
      }
      return patched;
    });
  } else if (topic.startsWith('project.') && payload.status) {
    next.status = payload.status as Project['status'];
  }
  return next;
}

/** Jittered exponential backoff: 1s, 2s, 4s ... capped at 30s, scaled by 50-100%. */
export function reconnectDelayMs(attempt: number, random: number = Math.random()): number {
  const base = Math.min(30_000, 1_000 * 2 ** attempt);
  return Math.round(base * (0.5 + random * 0.5));
}

/**
 * Subscribes to the project's SSE stream and calls `onPatch` for every `onchain_event` frame so
 * the page can patch state in place instead of refetching (no skeleton flicker). Reconnects with
 * jittered exponential backoff and closes the stream on unmount.
 */
export function useProjectRealtimeSync(
  projectId: string | undefined,
  onPatch: (payload: OnchainEventPayload) => void,
): void {
  const onPatchRef = useRef(onPatch);
  useEffect(() => {
    onPatchRef.current = onPatch;
  }, [onPatch]);

  useEffect(() => {
    if (!projectId) return;

    let disposed = false;
    let attempt = 0;
    let timer: ReturnType<typeof setTimeout> | null = null;
    let closeStream: (() => void) | null = null;

    const scheduleReconnect = () => {
      if (disposed) return;
      closeStream?.();
      closeStream = null;
      timer = setTimeout(connect, reconnectDelayMs(attempt));
      attempt += 1;
    };

    const connect = async () => {
      try {
        const apiUrl = process.env.NEXT_PUBLIC_API_URL || 'http://localhost:3001';
        const streamUrl = `${apiUrl}/api/projects/${projectId}/messages/stream`;
        const { eventSource, cleanup } = await createAuthenticatedEventSource(streamUrl);
        if (disposed) {
          cleanup();
          return;
        }
        closeStream = cleanup;

        eventSource.onopen = () => {
          attempt = 0;
        };
        eventSource.addEventListener('onchain_event', (event) => {
          try {
            const payload: OnchainEventPayload = JSON.parse((event as MessageEvent).data);
            onPatchRef.current(payload);
            if (typeof payload.ledger === 'number') {
              toast.info(`Confirmed on-chain at ledger ${payload.ledger}`, { duration: 3000 });
            }
          } catch {
            // ignore malformed frames
          }
        });
        eventSource.onerror = scheduleReconnect;
      } catch {
        scheduleReconnect();
      }
    };

    void connect();

    return () => {
      disposed = true;
      if (timer) clearTimeout(timer);
      closeStream?.();
    };
  }, [projectId]);
}
