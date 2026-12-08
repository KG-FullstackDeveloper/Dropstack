import { db } from "../database/db";
import { createId } from "../utils/id";

export interface AuditEvent {
  actorId?: string | null;
  actorRole: string;
  workspaceId?: string | null;
  action: string;
  resourceType: string;
  resourceId?: string | null;
  metadata?: Record<string, unknown>;
  ipAddress?: string | null;
}

export function recordAuditEvent(event: AuditEvent): void {
  db.prepare(`INSERT INTO audit_logs
    (id, actor_id, actor_role, workspace_id, action, resource_type,
     resource_id, metadata_json, ip_address, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
    .run(
      createId("audit"),
      event.actorId || null,
      event.actorRole.trim().toLowerCase(),
      event.workspaceId || null,
      event.action,
      event.resourceType,
      event.resourceId || null,
      JSON.stringify(event.metadata || {}),
      event.ipAddress || null,
      new Date().toISOString(),
    );
}
