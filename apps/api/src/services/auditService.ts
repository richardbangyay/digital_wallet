import type { Queryable } from '../lib/db';

export type ActorType = 'USER' | 'ADMIN' | 'SYSTEM' | 'WEBHOOK';

export interface AuditEntry {
  actorId?: string | null;
  actorType: ActorType;
  action: string;
  entityType: string;
  entityId: string;
  ipAddress?: string | null;
  userAgent?: string | null;
  metadata?: Record<string, unknown>;
}

/** Appends to the immutable audit_logs table. Pass a transaction client to make the entry atomic with the change. */
export async function writeAudit(q: Queryable, e: AuditEntry): Promise<void> {
  await q.query(
    `INSERT INTO audit_logs (actor_id, actor_type, action, entity_type, entity_id, ip_address, user_agent, metadata)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
    [
      e.actorId ?? null,
      e.actorType,
      e.action,
      e.entityType,
      e.entityId,
      normalizeIp(e.ipAddress),
      e.userAgent ?? null,
      JSON.stringify(e.metadata ?? {}),
    ],
  );
}

/** Express gives "::ffff:1.2.3.4" for IPv4 on dual-stack sockets; INET accepts both, but empty strings break it. */
export function normalizeIp(ip?: string | null): string | null {
  if (!ip) return null;
  return ip.startsWith('::ffff:') ? ip.slice(7) : ip;
}
