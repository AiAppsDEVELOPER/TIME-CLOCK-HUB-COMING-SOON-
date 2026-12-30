import { FieldValue, Transaction } from "firebase-admin/firestore";
import { db, paths } from "./firebase";

export interface AuditEntry {
  actorId: string | null; // null = system job
  action: string; // e.g. "auth.login", "pin.set", "entry.edit"
  entity: string; // e.g. "user", "timeEntry"
  entityId: string | null;
  before?: Record<string, unknown> | null;
  after?: Record<string, unknown> | null;
  reason?: string;
  meta?: Record<string, unknown>;
}

/** Writes one audit record. Pass a transaction to keep it atomic with the change. */
export function audit(cid: string, entry: AuditEntry, tx?: Transaction): void | Promise<unknown> {
  const ref = db.collection(paths.auditLog(cid)).doc();
  const data = { ...entry, at: FieldValue.serverTimestamp() };
  if (tx) {
    tx.set(ref, data);
    return;
  }
  return ref.set(data);
}
