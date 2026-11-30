import "server-only";

import { type Action, can, type Role } from "@/lib/auth/policy";
import { getSession, revokeAllForSubject, revokeSession, type Session } from "@/lib/auth/session";
import { getDb } from "@/lib/firestore/admin";
import { COLLECTIONS } from "@/lib/firestore/collections";

const TEAM_ROLES: ReadonlySet<unknown> = new Set(["admin", "editor", "viewer"]);

export type AccessGranted = { session: Session; role: Role; email: string };

export type IdentityResult =
  ({ ok: true } & AccessGranted) | { ok: false; reason: "no_session" | "inactive" | "error" };

export type AccessResult =
  | ({ ok: true } & AccessGranted)
  | { ok: false; reason: "no_session" | "inactive" | "error" | "forbidden" };

/** Rôle et adresse relus dans `members` ou `guests` ; `null` si le sujet n'est plus autorisé. */
async function readSubject(session: Session): Promise<{ role: Role; email: string } | null> {
  const collection = session.subjectType === "member" ? COLLECTIONS.members : COLLECTIONS.guests;
  const data = (await getDb().collection(collection).doc(session.subjectKey).get()).data();
  if (typeof data?.email !== "string") return null;
  if (session.subjectType === "member") {
    return data.active === true && TEAM_ROLES.has(data.role)
      ? { role: data.role as Role, email: data.email }
      : null;
  }
  return data.status === "active" ? { role: "guest", email: data.email } : null;
}

/**
 * Identité de la requête, **relue à chaque requête** (aucun rôle en session) :
 * - pas de session valide (cookie absent, mal formé, inconnu, expiré, au-delà de 90 jours) →
 *   `no_session` ;
 * - membre désactivé, supprimé ou de rôle invalide, invité révoqué ou supprimé → **toutes** les
 *   sessions du sujet sont révoquées, puis `inactive` ;
 * - toute erreur Firestore → `error` : refus, jamais d'ouverture.
 * `lastSeenAt` n'est réécrit qu'une fois par 24 h (`getSession`).
 */
export async function resolveIdentity(
  token: string | undefined,
  now: Date,
): Promise<IdentityResult> {
  try {
    const session = await getSession(token, now);
    if (session === null) return { ok: false, reason: "no_session" };
    const subject = await readSubject(session);
    if (subject === null) {
      await revokeAllForSubject(session.subjectKey);
      return { ok: false, reason: "inactive" };
    }
    return { ok: true, session, ...subject };
  } catch {
    // Jamais l'objet d'erreur : il peut contenir une adresse ou un jeton.
    console.error("Erreur de vérification de session.");
    return { ok: false, reason: "error" };
  }
}

/** Applique la matrice des droits (`can`) à une identité résolue. */
export function resolveAccess(identity: IdentityResult, action: Action): AccessResult {
  if (!identity.ok) return identity;
  if (!can(identity.role, action)) return { ok: false, reason: "forbidden" };
  return identity;
}

/**
 * Déconnexion : révoque la session du jeton, s'il en existe une valide ; rend son sujet (pour
 * l'audit) ou `null`. Membre et invité : même déroulé.
 */
export async function endSession(token: string | undefined, now: Date): Promise<string | null> {
  const session = await getSession(token, now);
  if (session === null) return null;
  await revokeSession(session.tokenHash);
  return session.subjectKey;
}
