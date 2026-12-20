import { setTimeout as delay } from 'node:timers/promises';
import { logger } from '../../shared/utils/logger.js';

type NotificationJob = {
  name: string;
  run: () => Promise<unknown>;
};

export class NotificationDispatchQueue {
  private readonly waiting: NotificationJob[] = [];
  private readonly idleWaiters: Array<() => void> = [];
  private running = 0;

  constructor(private readonly retryDelayMs = 100) {}

  enqueue(name: string, run: NotificationJob['run']): void {
    this.waiting.push({ name, run });
    this.pump();
  }

  async drain(): Promise<void> {
    if (this.running === 0 && this.waiting.length === 0) return;
    await new Promise<void>((resolve) => this.idleWaiters.push(resolve));
  }

  private pump(): void {
    while (this.running < 2 && this.waiting.length > 0) {
      const job = this.waiting.shift()!;
      this.running++;
      void this.dispatch(job).finally(() => {
        this.running--;
        this.pump();
        if (this.running === 0) {
          for (const resolve of this.idleWaiters.splice(0)) resolve();
        }
      });
    }
  }

  private async dispatch({ name, run }: NotificationJob): Promise<void> {
    for (let attempt = 1; attempt <= 3; attempt++) {
      try {
        await run();
        return;
      } catch (error) {
        if (attempt === 3) {
          logger.error('Notification dispatch dead letter', {
            event: 'notification_dispatch_dead_letter',
            job: name,
            attempts: attempt,
            error: error instanceof Error ? error.message : String(error),
          });
        } else {
          await delay(this.retryDelayMs * 2 ** (attempt - 1));
        }
      }
    }
  }
}

export const notificationQueue = new NotificationDispatchQueue();
