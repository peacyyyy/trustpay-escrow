import { createHash } from 'node:crypto';
import type { AuditHead, AuditLog } from '@prisma/client';
import { prisma } from '../config/prisma.js';

export function hashAuditEntry(entry: Omit<AuditLog, 'entryHash'>): string {
  const fields = [
    entry.projectId, entry.sequence, entry.prevHash, entry.action,
    entry.metadataJson, entry.txHash, entry.actorAddress, entry.ledger,
    entry.eventId, entry.createdAt.getTime(),
  ];
  const hash = createHash('sha256');
  for (const field of fields) {
    if (field === null) {
      hash.update('-1:');
    } else {
      const value = String(field);
      hash.update(`${Buffer.byteLength(value)}:`).update(value);
    }
  }
  return hash.digest('hex');
}

export function verifyAuditChain(projectId: string, entries: AuditLog[], head: AuditHead | null): boolean {
  let previous: string | null = null;
  for (const [index, entry] of entries.entries()) {
    if (entry.projectId !== projectId || entry.sequence !== index + 1 ||
        entry.prevHash !== previous || hashAuditEntry(entry) !== entry.entryHash) {
      return false;
    }
    previous = entry.entryHash;
  }
  return head === null
    ? entries.length === 0
    : head.sequence === entries.length && head.entryHash === previous;
}

function readMetadata(metadataJson: string): unknown {
  try {
    return JSON.parse(metadataJson) as unknown;
  } catch {
    // A corrupted record should remain inspectable with chainValid set to false.
    return metadataJson;
  }
}

export async function readAuditLog(projectId: string) {
  const [entries, head] = await prisma.$transaction([
    prisma.auditLog.findMany({ where: { projectId }, orderBy: { sequence: 'asc' } }),
    prisma.auditHead.findUnique({ where: { projectId } }),
  ], { isolationLevel: 'RepeatableRead' });
  return {
    chainValid: verifyAuditChain(projectId, entries, head),
    entries: entries.map((entry) => ({
      ...entry,
      metadataJson: readMetadata(entry.metadataJson),
      ledger: entry.ledger === null ? null : Number(entry.ledger),
    })),
  };
}

export async function appendIndexedAuditEvent(
  projectId: string,
  event: { id: string; topicString: string; ledger: number; txHash?: string },
  metadata: Record<string, unknown>,
): Promise<void> {
  await prisma.$executeRaw`SELECT public.append_project_audit(
    ${projectId}::uuid, NULL::text, ${event.topicString}::text, ${JSON.stringify(metadata)}::jsonb,
    ${event.txHash ?? null}::text, ${BigInt(event.ledger)}::bigint, ${event.id}::text
  )`;
}
