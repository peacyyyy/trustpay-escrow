import { randomUUID } from 'crypto';
import type { IncomingMessage, Server } from 'http';
import type { Duplex } from 'stream';
import type { Redis } from 'ioredis';
import { WebSocketServer, WebSocket } from 'ws';
import * as Y from 'yjs';
import * as decoding from 'lib0/decoding';
import * as encoding from 'lib0/encoding';
import * as syncProtocol from 'y-protocols/sync';
import * as awarenessProtocol from 'y-protocols/awareness';
import { prisma } from '../config/prisma.js';
import { env } from '../config/env.js';
import { redisCache } from '../config/redis.js';
import { logger } from '../shared/utils/logger.js';

const SAVE_DELAY_MS = 250;
const EVICTION_DELAY_MS = 60_000;
const SNAPSHOT_ORIGIN = Symbol('collab-snapshot');
const MESSAGE_SYNC = 0;
const MESSAGE_AWARENESS = 1;
const MESSAGE_QUERY_AWARENESS = 2;
const ROOM_PATH = /^\/collab\/([A-Za-z0-9_-]{1,128})$/;
export const COLLAB_SYNC_CHANNEL = 'trustpay:collab:sync';
const REMOTE_PUBSUB_ORIGIN = Symbol('collab-remote-pubsub');

interface CollabEnvelope {
  instanceId: string;
  roomId: string;
  updateBase64: string;
}

const collabInstanceId = randomUUID();
let collabSubscriber: Redis | null = null;

function ensureCollabBackplane(): void {
  if (collabSubscriber || !env.redisUrl) return;
  const sub = redisCache.createSubscriberClient();
  if (!sub) return;
  collabSubscriber = sub;

  sub.on('message', (channel: string, raw: string) => {
    if (channel !== COLLAB_SYNC_CHANNEL) return;
    try {
      const envPayload = JSON.parse(raw) as CollabEnvelope;
      if (!envPayload || envPayload.instanceId === collabInstanceId) return;
      const room = rooms.get(envPayload.roomId);
      if (!room) return;
      const update = new Uint8Array(Buffer.from(envPayload.updateBase64, 'base64'));
      Y.applyUpdate(room.doc, update, REMOTE_PUBSUB_ORIGIN);
    } catch (err: any) {
      logger.warn(`[Collaboration] Failed to apply remote Pub/Sub Yjs update: ${err?.message || err}`);
    }
  });

  sub
    .connect()
    .then(() => sub.subscribe(COLLAB_SYNC_CHANNEL))
    .catch((err: any) => {
      logger.warn(`[Collaboration] Failed to connect Redis Pub/Sub subscriber: ${err?.message || err}`);
    });
}

export async function shutdownCollaboration(): Promise<void> {
  if (collabSubscriber) {
    const sub = collabSubscriber;
    collabSubscriber = null;
    try {
      if (sub.status === 'ready') {
        await sub.unsubscribe(COLLAB_SYNC_CHANNEL);
      }
      await sub.quit();
    } catch {
      sub.disconnect();
    }
  }
  await Promise.all([...rooms].map(async ([roomId, room]) => {
    clearTimeout(room.evictionTimer);
    clearTimeout(room.saveTimer);
    try {
      await room.ready;
      await flushRoom(roomId, room);
    } finally {
      clearTimeout(room.saveTimer);
      room.awareness.destroy();
      room.doc.destroy();
    }
  }));
  rooms.clear();
}

interface CollaborationRoom {
  doc: Y.Doc;
  awareness: awarenessProtocol.Awareness;
  clients: Set<WebSocket>;
  ready: Promise<void>;
  dirty: boolean;
  write: Promise<void>;
  saveTimer?: ReturnType<typeof setTimeout>;
  evictionTimer?: ReturnType<typeof setTimeout>;
}

const rooms = new Map<string, CollaborationRoom>();

async function saveSnapshot(roomId: string, snapshot: Uint8Array): Promise<void> {
  const store = prisma.collaborationDocument;
  // Merge concurrent replica snapshots before publishing a new database revision.
  for (let attempt = 0; attempt < 8; attempt += 1) {
    const existing = await store.findUnique({ where: { roomId } });
    if (!existing) {
      try {
        await store.create({ data: { roomId, stateBase64: Buffer.from(snapshot).toString('base64') } });
        return;
      } catch (error) {
        if ((error as { code?: string })?.code !== 'P2002') throw error;
        continue;
      }
    }
    const merged = Y.mergeUpdates([Buffer.from(existing.stateBase64, 'base64'), snapshot]);
    const { count } = await store.updateMany({
      where: { roomId, stateBase64: existing.stateBase64 },
      data: { stateBase64: Buffer.from(merged).toString('base64') },
    });
    if (count) return;
  }
  throw new Error('Collaboration snapshot changed during save');
}

function scheduleSave(roomId: string, room: CollaborationRoom): void {
  clearTimeout(room.saveTimer);
  room.saveTimer = setTimeout(() => void flushRoom(roomId, room), SAVE_DELAY_MS);
  room.saveTimer.unref();
}

function flushRoom(roomId: string, room: CollaborationRoom): Promise<void> {
  clearTimeout(room.saveTimer);
  room.write = room.write.then(async () => {
    if (!room.dirty) return;
    room.dirty = false;
    try {
      await saveSnapshot(roomId, Y.encodeStateAsUpdate(room.doc));
    } catch (error) {
      room.dirty = true;
      logger.error('Unable to persist collaboration room', { roomId, error });
      scheduleSave(roomId, room);
    }
  });
  return room.write;
}

function scheduleEviction(roomId: string, room: CollaborationRoom): void {
  room.evictionTimer = setTimeout(async () => {
    if (room.clients.size || rooms.get(roomId) !== room) return;
    await flushRoom(roomId, room);
    if (room.clients.size || rooms.get(roomId) !== room) return;
    if (room.dirty) {
      scheduleEviction(roomId, room);
      return;
    }
    room.awareness.destroy();
    room.doc.destroy();
    rooms.delete(roomId);
  }, EVICTION_DELAY_MS);
  room.evictionTimer.unref();
}

function getRoom(roomId: string): CollaborationRoom {
  const existing = rooms.get(roomId);
  if (existing) {
    clearTimeout(existing.evictionTimer);
    return existing;
  }

  const doc = new Y.Doc({ guid: `trustpay-scope-${roomId}` });
  const awareness = new awarenessProtocol.Awareness(doc);
  const ready = prisma.collaborationDocument.findUnique({ where: { roomId } }).then((saved) => {
    if (saved) Y.applyUpdate(doc, Buffer.from(saved.stateBase64, 'base64'), SNAPSHOT_ORIGIN);
  });
  const room: CollaborationRoom = {
    doc, awareness, clients: new Set(), ready, dirty: false, write: Promise.resolve(),
  };

  doc.on('update', (update: Uint8Array, origin: unknown) => {
    if (origin === SNAPSHOT_ORIGIN) return;
    room.dirty = true;
    scheduleSave(roomId, room);
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    syncProtocol.writeUpdate(encoder, update);
    const payload = encoding.toUint8Array(encoder);
    room.clients.forEach((client) => {
      if (client !== origin && client.readyState === WebSocket.OPEN) client.send(payload);
    });

    // Bridge local Yjs updates to peer replicas without echoing remote updates
    if (origin !== REMOTE_PUBSUB_ORIGIN && redisCache.isReady()) {
      const envelope: CollabEnvelope = {
        instanceId: collabInstanceId,
        roomId,
        updateBase64: Buffer.from(update).toString('base64'),
      };
      redisCache.publish(COLLAB_SYNC_CHANNEL, JSON.stringify(envelope)).catch(() => {});
    }
  });

  awareness.on('update', ({ added, updated, removed }: { added: number[]; updated: number[]; removed: number[] }, origin: unknown) => {
    if (origin instanceof WebSocket) return;
    const clients = [...added, ...updated, ...removed];
    if (clients.length === 0) return;
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, clients));
    const payload = encoding.toUint8Array(encoder);
    room.clients.forEach((client) => {
      if (client.readyState === WebSocket.OPEN) client.send(payload);
    });
  });

  rooms.set(roomId, room);
  return room;
}

function broadcastToRoom(room: CollaborationRoom, payload: Uint8Array, except?: WebSocket) {
  room.clients.forEach((client) => {
    if (client !== except && client.readyState === WebSocket.OPEN) {
      client.send(payload);
    }
  });
}

function handleMessage(room: CollaborationRoom, ws: WebSocket, data: Buffer) {
  if (data.length === 0) return;
  const messageType = data[0];
  const payload = data.subarray(1);

  if (messageType === MESSAGE_SYNC) {
    const decoder = decoding.createDecoder(payload);
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_SYNC);
    try {
      syncProtocol.readSyncMessage(decoder, encoder, room.doc, ws, (error: any) => {
        logger.warn(`Yjs sync message failed for collaboration room: ${error.message}`);
      });
      if (encoding.length(encoder) > 1) {
        ws.send(encoding.toUint8Array(encoder));
      }
    } catch (error: any) {
      logger.warn(`Invalid Yjs sync payload: ${error.message}`);
    }
    return;
  }

  if (messageType === MESSAGE_AWARENESS) {
    awarenessProtocol.applyAwarenessUpdate(room.awareness, payload, ws);
    broadcastToRoom(room, data, ws);
    return;
  }

  if (messageType === MESSAGE_QUERY_AWARENESS) {
    const states = room.awareness.getStates();
    const encoder = encoding.createEncoder();
    encoding.writeVarUint(encoder, MESSAGE_AWARENESS);
    encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(room.awareness, [...states.keys()]));
    ws.send(encoding.toUint8Array(encoder));
  }
}

function handleConnection(ws: WebSocket, roomId: string, room: CollaborationRoom) {
  room.clients.add(ws);
  logger.info(`Collaboration client joined room ${roomId} (${room.clients.size} clients)`);

  ws.on('message', (data: WebSocket.RawData) => {
    const buffer = Array.isArray(data)
      ? Buffer.concat(data)
      : Buffer.isBuffer(data)
        ? data
        : Buffer.from(data as ArrayBuffer);
    handleMessage(room, ws, buffer);
  });

  ws.on('close', () => {
    room.clients.delete(ws);
    logger.info(`Collaboration client left room ${roomId} (${room.clients.size} clients)`);
    if (room.clients.size === 0) {
      if (rooms.get(roomId) !== room) return;
      void flushRoom(roomId, room);
      scheduleEviction(roomId, room);
    }
  });

  ws.on('error', (error) => {
    logger.warn(`Collaboration websocket error in room ${roomId}: ${error.message}`);
  });
}

export function attachCollaborationWebSocket(server: Server): WebSocketServer {
  ensureCollabBackplane();
  const wss = new WebSocketServer({ noServer: true });

  server.on('upgrade', async (req: IncomingMessage, socket: Duplex, head: Buffer) => {
    try {
      const host = req.headers.host || 'localhost';
      const url = new URL(req.url || '/', `http://${host}`);
      const match = url.pathname.match(ROOM_PATH);

      if (!match) {
        socket.destroy();
        return;
      }

      const roomId = match[1];
      const room = getRoom(roomId);
      try {
        await room.ready;
      } catch (error) {
        if (rooms.get(roomId) === room) {
          rooms.delete(roomId);
          clearTimeout(room.saveTimer);
          room.awareness.destroy();
          room.doc.destroy();
        }
        throw error;
      }

      if (socket.destroyed || rooms.get(roomId) !== room) {
        if (!room.clients.size && rooms.get(roomId) === room) scheduleEviction(roomId, room);
        socket.destroy();
        return;
      }

      wss.handleUpgrade(req, socket, head, (ws) => {
        handleConnection(ws, roomId, room);
      });
      if (!room.clients.size) scheduleEviction(roomId, room);
    } catch (error: any) {
      logger.warn(`Collaboration upgrade failed: ${error.message}`);
      socket.destroy();
    }
  });

  return wss;
}
