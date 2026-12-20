import { describe, expect, it } from 'vitest';
import type { AuditLog } from '@prisma/client';
import { hashAuditEntry, verifyAuditChain } from '../services/auditLog.service.js';

const projectId = 'b91150ef-79f6-4842-a46c-ddc63f8c138e';

function makeChain() {
  const entries: AuditLog[] = [];
  for (const [index, action] of ['projects.insert', 'proposals.insert', 'proposals.update', 'milestones.update', 'milestone.approved'].entries()) {
    const entry = {
      projectId,
      sequence: index + 1,
      prevHash: entries.at(-1)?.entryHash ?? null,
      actorAddress: null,
      action,
      metadataJson: '{}',
      ledger: index === 4 ? 100n : null,
      txHash: index === 4 ? 'transaction-hash' : null,
      eventId: index === 4 ? 'soroban-event-id' : null,
      createdAt: new Date('2026-01-01T00:00:00.000Z'),
    };
    entries.push({ ...entry, entryHash: hashAuditEntry(entry) });
  }
  const { sequence, entryHash } = entries[4];
  return { entries, head: { projectId, sequence, entryHash } };
}

describe('project audit integrity', () => {
  it('verifies a chain of five lifecycle events and its saved head', () => {
    const { entries, head } = makeChain();
    expect(verifyAuditChain(projectId, entries, head)).toBe(true);
  });

  it('detects changed metadata and mid-chain or trailing deletions', () => {
    const { entries, head } = makeChain();
    const modified = entries.map((entry) =>
      entry.sequence === 3 ? { ...entry, metadataJson: '{"status":"modified"}' } : entry);
    expect(verifyAuditChain(projectId, modified, head)).toBe(false);
    expect(verifyAuditChain(projectId, entries.filter((entry) => entry.sequence !== 3), head)).toBe(false);
    expect(verifyAuditChain(projectId, entries.slice(0, -1), head)).toBe(false);
    expect(verifyAuditChain(projectId, [], head)).toBe(false);
  });
});
