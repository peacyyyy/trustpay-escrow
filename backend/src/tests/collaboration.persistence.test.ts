import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { describe, expect, it, vi } from 'vitest';
import WebSocket from 'ws';
import * as Y from 'yjs';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import {
  attachCollaborationWebSocket,
  shutdownCollaboration,
} from '../services/collaboration.service.js';

const { snapshots, reads } = vi.hoisted(() => ({ snapshots: new Map<string, string>(), reads: vi.fn() }));
vi.mock('../config/prisma.js', () => ({
  prisma: {
    collaborationDocument: {
      async findUnique({ where }: { where: { roomId: string } }) {
        reads(where.roomId);
        const stateBase64 = snapshots.get(where.roomId);
        return stateBase64 ? { stateBase64 } : null;
      },
      async create({ data }: { data: { roomId: string; stateBase64: string } }) {
        snapshots.set(data.roomId, data.stateBase64);
      },
      async updateMany({ where, data }: {
        where: { roomId: string; stateBase64: string };
        data: { stateBase64: string };
      }) {
        if (snapshots.get(where.roomId) !== where.stateBase64) return { count: 0 };
        snapshots.set(where.roomId, data.stateBase64);
        return { count: 1 };
      },
    },
  },
}));

function encodeSync(write: (encoder: encoding.Encoder) => void): Uint8Array {
  const encoder = encoding.createEncoder();
  encoding.writeVarUint(encoder, 0);
  write(encoder);
  return encoding.toUint8Array(encoder);
}

describe('collaboration persistence', () => {
  it('flushes the last client update and restores map and array state after idle eviction', async () => {
    const server = createServer();
    const websocket = attachCollaborationWebSocket(server);
    const original = new Y.Doc();
    const restored = new Y.Doc();
    const realSetTimeout = globalThis.setTimeout;
    let evictionDone: Promise<void> | undefined;
    const timerSpy = vi.spyOn(globalThis, 'setTimeout').mockImplementation((callback, delay, ...args) => {
      if (delay !== 60_000) return realSetTimeout(callback, delay, ...args);
      return realSetTimeout(() => {
        evictionDone = Promise.resolve(callback(...args));
      }, 10);
    });

    try {
      server.listen(0, '127.0.0.1');
      await once(server, 'listening');
      const url = `ws://127.0.0.1:${(server.address() as AddressInfo).port}/collab/project-1`;

      const clientA = new WebSocket(url);
      await once(clientA, 'open');
      original.getMap('scope').set('title', 'Escrow project');
      original.getArray('tasks').push(['Draft', 'Review']);
      clientA.send(encodeSync((encoder) => syncProtocol.writeUpdate(encoder, Y.encodeStateAsUpdate(original))));
      clientA.close();
      await once(clientA, 'close');
      await vi.waitFor(() => expect(snapshots.has('project-1')).toBe(true));

      await vi.waitFor(() => expect(evictionDone).toBeDefined());
      await evictionDone;
      const readCount = reads.mock.calls.length;
      const clientB = new WebSocket(url);
      await once(clientB, 'open');
      expect(reads.mock.calls.length).toBe(readCount + 1);
      const response = once(clientB, 'message');
      clientB.send(encodeSync((encoder) => syncProtocol.writeSyncStep1(encoder, restored)));
      const [payload] = await response;
      const decoder = decoding.createDecoder(payload);
      expect(decoding.readVarUint(decoder)).toBe(0);
      syncProtocol.readSyncMessage(decoder, encoding.createEncoder(), restored, null);
      expect(restored.getMap('scope').get('title')).toBe('Escrow project');
      expect(restored.getArray('tasks').toArray()).toEqual(['Draft', 'Review']);
      clientB.close();
      await once(clientB, 'close');
    } finally {
      timerSpy.mockRestore();
      for (const client of websocket.clients) client.terminate();
      websocket.close();
      await shutdownCollaboration();
      original.destroy();
      restored.destroy();
      server.close();
    }
  });
});
