import { describe, expect, it, vi } from 'vitest';
import { NotificationDispatchQueue } from '../modules/notifications/notificationQueue.service.js';
import { logger } from '../shared/utils/logger.js';

describe('NotificationDispatchQueue', () => {
  it('waits for two retries and delivers on the third attempt', async () => {
    const queue = new NotificationDispatchQueue(1);
    const dispatch = vi.fn()
      .mockRejectedValueOnce(new Error('database unavailable'))
      .mockRejectedValueOnce(new Error('database unavailable'))
      .mockResolvedValueOnce(undefined);

    queue.enqueue('milestone-approved', dispatch);
    await queue.drain();

    expect(dispatch).toHaveBeenCalledTimes(3);
  });

  it('drains waiting jobs as well as in-flight jobs', async () => {
    const queue = new NotificationDispatchQueue();
    let release!: () => void;
    const blocked = new Promise<void>((resolve) => { release = resolve; });
    const waiting = vi.fn().mockResolvedValue(undefined);
    queue.enqueue('first', () => blocked);
    queue.enqueue('second', () => blocked);
    queue.enqueue('waiting', waiting);
    const drained = vi.fn();
    const completion = queue.drain().then(drained);

    await Promise.resolve();
    expect(waiting).not.toHaveBeenCalled();
    expect(drained).not.toHaveBeenCalled();

    release();
    await completion;

    expect(waiting).toHaveBeenCalledOnce();
    expect(drained).toHaveBeenCalledOnce();
  });

  it('logs the dead letter after the last attempt and still drains', async () => {
    const queue = new NotificationDispatchQueue(1);
    const error = vi.spyOn(logger, 'error').mockImplementation(() => logger);
    try {
      queue.enqueue('proposal-accepted', async () => { throw new Error('database unavailable'); });
      await queue.drain();
      expect(error).toHaveBeenCalledWith('Notification dispatch dead letter', {
        event: 'notification_dispatch_dead_letter',
        job: 'proposal-accepted',
        attempts: 3,
        error: 'database unavailable',
      });
    } finally {
      error.mockRestore();
    }
  });
});
