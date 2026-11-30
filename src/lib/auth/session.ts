import "server-only";

import { type DocumentData, GrpcStatus, Timestamp } from "firebase-admin/firestore";

import { getDb } from "@/lib/firestore/admin";
import { COLLECTIONS } from "@/lib/firestore/collections";
import { generateToken, sha256Hex } from "@/lib/security/crypto";

export type SubjectType = "member" | "guest";

/**
 * Session serveur. Aucun rôle stocké : il est relu dans `members` / `guests`
 * à chaque requête (Tâche 11), pour qu'une rétrogradation prenne effet aussitôt.
 */
export type Session = {
  tokenHash: string;
  subjectType: SubjectType;
  /** `hashPii(email)` : jamais d'e-mail en clair dans `sessions`. */
  subjectKey: string;
  createdAt: Date;
  lastSeenAt: Date;
  /** Échéance effective : jamais au-delà de `absoluteExpiresAt`. */
  expiresAt: Date;
  /** Échéance absolue = `createdAt` + 90 j (calculée, non stockée) : plafond sans exception. */
  absoluteExpiresAt: Date;
};

const DAY_MS = 24 * 60 * 60 * 1000;

/** Équipe : 30 jours glissants. */
export const TEAM_SESSION_MS = 30 * DAY_MS;
/** Invité : 90 jours absolus, jamais prolongés. */
export const GUEST_SESSION_MS = 90 * DAY_MS;
/**
 * Plafond absolu de toute session (équipe et invité) : 90 jours après `createdAt`, sans
 * exception. Calculé depuis `createdAt` (champ déjà stocké, jamais réécrit), et non stocké :
 * une seule source de vérité, aucune migration, et une session ancienne ou altérée dont
 * `expiresAt` dépasserait le plafond est quand même refusée.
 */
export const SESSION_ABSOLUTE_MS = 90 * DAY_MS;
/**
 * Délai avant réécriture de `lastSeenAt` (membre et invité) ; pour un membre,
 * la même écriture prolonge `expiresAt`.
 */
export const TEAM_REFRESH_AFTER_MS = DAY_MS;

/** Format exact de `generateToken()` : 32 octets en base64url. */
const TOKEN_PATTERN = /^[A-Za-z0-9_-]{43}$/;
/** Empreinte SHA-256 ou HMAC-SHA256 en hexadécimal minuscule. */
const HEX_DIGEST_PATTERN = /^[0-9a-f]{64}$/;

function sessions() {
  return getDb().collection(COLLECTIONS.sessions);
}

function durationFor(subjectType: SubjectType): number {
  return subjectType === "member" ? TEAM_SESSION_MS : GUEST_SESSION_MS;
}

function earliest(a: Date, b: Date): Date {
  return a.getTime() <= b.getTime() ? a : b;
}

function toSession(tokenHash: string, data: DocumentData | undefined): Session | null {
  if (
    (data?.subjectType !== "member" && data?.subjectType !== "guest") ||
    typeof data.subjectKey !== "string" ||
    !(data.createdAt instanceof Timestamp) ||
    !(data.lastSeenAt instanceof Timestamp) ||
    !(data.expiresAt instanceof Timestamp)
  ) {
    return null;
  }
  const createdAt = data.createdAt.toDate();
  const absoluteExpiresAt = new Date(createdAt.getTime() + SESSION_ABSOLUTE_MS);
  return {
    tokenHash,
    subjectType: data.subjectType,
    subjectKey: data.subjectKey,
    createdAt,
    lastSeenAt: data.lastSeenAt.toDate(),
    expiresAt: earliest(data.expiresAt.toDate(), absoluteExpiresAt),
    absoluteExpiresAt,
  };
}

function isNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === GrpcStatus.NOT_FOUND
  );
}

/**
 * Crée une session : document `sessions/{sha256Hex(token)}`. Le jeton n'est jamais
 * stocké ; il n'est renvoyé qu'ici, pour le cookie.
 */
export async function createSession(
  input: { subjectType: SubjectType; subjectKey: string },
  now: Date,
): Promise<{ token: string; expiresAt: Date; absoluteExpiresAt: Date }> {
  if (!HEX_DIGEST_PATTERN.test(input.subjectKey)) {
    // Garde-fou : une adresse en clair ne doit jamais atterrir dans `sessions`.
    throw new Error("subjectKey invalide : empreinte hexadécimale de 64 caractères attendue.");
  }
  const token = generateToken();
  const absoluteExpiresAt = new Date(now.getTime() + SESSION_ABSOLUTE_MS);
  const expiresAt = earliest(
    new Date(now.getTime() + durationFor(input.subjectType)),
    absoluteExpiresAt,
  );
  await sessions().doc(sha256Hex(token)).create({
    subjectType: input.subjectType,
    subjectKey: input.subjectKey,
    createdAt: now,
    lastSeenAt: now,
    expiresAt,
  });
  // `absoluteExpiresAt` sert au Max-Age du cookie, posé une fois et jamais reposé.
  return { token, expiresAt, absoluteExpiresAt };
}

/**
 * Session valide pour ce jeton, ou `null`.
 * - absent ou mal formé → `null` sans lecture ;
 * - expirée (`now >= expiresAt`, `expiresAt` étant plafonné à `createdAt` + 90 j) → supprimée
 *   puis `null` ;
 * - `lastSeenAt` plus vieux que 24 h → `lastSeenAt = now`, et pour un membre
 *   `expiresAt = min(now + 30 j, createdAt + 90 j)` ; un invité n'est jamais prolongé ;
 * - révoquée pendant cette mise à jour → `null` (jamais d'erreur).
 */
export async function getSession(token: string | undefined, now: Date): Promise<Session | null> {
  if (token === undefined || !TOKEN_PATTERN.test(token)) return null;

  const tokenHash = sha256Hex(token);
  const ref = sessions().doc(tokenHash);
  const session = toSession(tokenHash, (await ref.get()).data());
  if (!session) return null;

  if (now.getTime() >= session.expiresAt.getTime()) {
    await ref.delete();
    return null;
  }

  if (now.getTime() - session.lastSeenAt.getTime() <= TEAM_REFRESH_AFTER_MS) return session;

  const refreshed: Session = {
    ...session,
    lastSeenAt: now,
    expiresAt:
      session.subjectType === "member"
        ? earliest(new Date(now.getTime() + TEAM_SESSION_MS), session.absoluteExpiresAt)
        : session.expiresAt,
  };
  try {
    // `update` échoue si le document n'existe plus : une session révoquée
    // n'est jamais recréée.
    await ref.update({ lastSeenAt: refreshed.lastSeenAt, expiresAt: refreshed.expiresAt });
  } catch (error) {
    if (isNotFound(error)) return null;
    throw error;
  }
  return refreshed;
}

/** Révoque une session (suppression immédiate). Empreinte mal formée → aucune opération. */
export async function revokeSession(tokenHash: string): Promise<void> {
  if (!HEX_DIGEST_PATTERN.test(tokenHash)) return;
  await sessions().doc(tokenHash).delete();
}

/** Taille des lots de `revokeAllForSubject` (requête bornée). */
const REVOKE_BATCH_SIZE = 500;

/**
 * Révoque toutes les sessions d'un sujet, par lots de 500 ; rend leur nombre.
 * Clé mal formée → 0. Une suppression en échec → erreur générique
 * « révocation incomplète », levée dès le lot concerné (sinon la même session
 * reviendrait au lot suivant, sans fin).
 */
export async function revokeAllForSubject(subjectKey: string): Promise<number> {
  if (!HEX_DIGEST_PATTERN.test(subjectKey)) return 0;
  const query = sessions().where("subjectKey", "==", subjectKey).limit(REVOKE_BATCH_SIZE);
  const writer = getDb().bulkWriter();
  let revoked = 0;
  try {
    for (;;) {
      const snapshot = await query.get();
      if (snapshot.empty) return revoked;
      let failed = false;
      // Chaque suppression reçoit son gestionnaire immédiatement : aucun rejet non géré.
      const settled = snapshot.docs.map((doc) =>
        writer.delete(doc.ref).then(
          () => undefined,
          () => {
            failed = true;
          },
        ),
      );
      await writer.flush();
      await Promise.all(settled);
      if (failed) throw new Error("révocation incomplète");
      revoked += snapshot.size;
    }
  } finally {
    await writer.close();
  }
}
