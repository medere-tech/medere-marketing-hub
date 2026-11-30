import "server-only";

import { type AuditEvent, type AuditPayload, appendAuditLog } from "@/lib/audit/log";

/**
 * Audit en meilleur effort : un échec du journal ne bloque jamais le parcours. Filet :
 * `console.error` avec un texte fixe, le nom de l'événement et l'étape, jamais l'objet d'erreur.
 */
export async function appendAuditLogBestEffort(
  event: AuditEvent,
  payload: AuditPayload,
  now: Date,
  stage: string,
): Promise<void> {
  try {
    await appendAuditLog(event, payload, now);
  } catch {
    console.error("Échec d'écriture du journal d'audit.", event, stage);
  }
}
