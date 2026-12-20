import { createServer } from 'http';
import { app } from './app.js';
import { env } from './config/env.js';
import { logger } from './shared/utils/logger.js';
import { startAutoReleaseWorker } from './modules/auto-release/autoRelease.service.js';
import { startIndexerWorker } from './services/indexer.service.js';
import { stopIndexerWorker } from './services/indexer.service.js';
import { attachCollaborationWebSocket, shutdownCollaboration } from './services/collaboration.service.js';
import { realtimeService } from './services/realtime.service.js';
import { redisCache } from './config/redis.js';
import { disconnectPrisma } from './config/prisma.js';
import { notificationQueue } from './modules/notifications/notificationQueue.service.js';

const server = createServer(app);
const collaborationWebSocket = attachCollaborationWebSocket(server);
let autoReleaseTimer: NodeJS.Timeout | undefined;
let shuttingDown = false;

server.listen(env.port, () => {
  logger.info(`Server listening on port ${env.port} in ${env.nodeEnv} mode (Modular Domain Architecture)`);
  autoReleaseTimer = startAutoReleaseWorker();
  startIndexerWorker();
});

async function shutdown(signal: string): Promise<void> {
  if (shuttingDown) return;
  shuttingDown = true;
  logger.info(`Received ${signal}; beginning graceful shutdown`);
  if (autoReleaseTimer) clearInterval(autoReleaseTimer);
  stopIndexerWorker();
  const httpClosed = new Promise<void>((resolve) => server.close(() => resolve()));
  for (const socket of collaborationWebSocket.clients) socket.terminate();
  collaborationWebSocket.close();
  await realtimeService.shutdown();
  await httpClosed;
  await shutdownCollaboration();
  await notificationQueue.drain();
  await redisCache.disconnect();
  await disconnectPrisma();
}

for (const signal of ['SIGTERM', 'SIGINT'] as const) {
  process.once(signal, () => {
    shutdown(signal).catch((error) => {
      logger.error(`Graceful shutdown failed: ${error instanceof Error ? error.message : String(error)}`);
      process.exitCode = 1;
    });
  });
}
