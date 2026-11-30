import "server-only";

import { GrpcStatus } from "firebase-admin/firestore";

import { type GoogleIdentity, GoogleTokenUnavailableError } from "@/lib/auth/google-token";
import { nonceMatches } from "@/lib/auth/login-nonce";
import { isTeamEmail, TEAM_DOMAIN } from "@/lib/auth/policy";
import { getDb } from "@/lib/firestore/admin";
import { COLLECTIONS } from "@/lib/firestore/collections";
import { sha256Hex } from "@/lib/security/crypto";
import { subjectKeyFor } from "@/lib/security/pii";

const TEAM_ROLES: ReadonlySet<unknown> = new Set(["admin", "editor", "viewer"]);

/** Âge maximal du jeton (`iat`) : même durée que le cookie de nonce. */
export const LOGIN_TOKEN_MAX_AGE_MS = 10 * 60 * 1000;
/** Durée de conservation d'un nonce consommé : au-delà de la vie d'un ID token (1 h + 300 s). */
export const CONSUMED_NONCE_TTL_MS = 2 * 60 * 60 * 1000;

export type TeamLoginResult =
  | { ok: true; subjectKey: string }
  | {
      ok: false;
      reason: "invalid_token" | "google_unavailable" | "nonce" | "unverified" | "domain";
    }
  /** Adresse `@medere.fr` du Workspace : l'empreinte est rendue pour l'audit (jamais l'adresse). */
  | { ok: false; reason: "not_member" | "inactive"; subjectKey: string };

function isAlreadyExists(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === GrpcStatus.ALREADY_EXISTS
  );
}

/**
 * Connexion équipe. Dans l'ordre :
 * 1. jeton Google valide (signature, exp, iss, aud) ; certificats indisponibles → `google_unavailable` ;
 * 2. nonce du jeton égal à celui du cookie ;
 * 3. jeton frais : `iat` de moins de 10 min ;
 * 4. `email_verified` ;
 * 5. Workspace `hd === "medere.fr"` ET adresse `@medere.fr` ;
 * 6. **consommation du nonce** : `login_nonces/{sha256Hex(nonce)}` créé par `create()`, qui échoue
 *    s'il existe déjà → `nonce` (usage unique côté serveur, y compris en concurrence) ; toute autre
 *    erreur Firestore est propagée. Un compte hors domaine ne provoque donc aucune écriture ;
 * 7. membre présent, actif et de rôle `admin` | `editor` | `viewer` dans `members` (rôle invalide
 *    = `inactive`).
 * Le rôle n'est **pas** recopié dans la session : il est relu à chaque requête.
 */
export async function verifyTeamLogin(
  idToken: string,
  expectedNonce: string | undefined,
  deps: {
    verifyIdToken: (idToken: string) => Promise<GoogleIdentity>;
    pepper: string;
    now: Date;
  },
): Promise<TeamLoginResult> {
  let identity: GoogleIdentity;
  try {
    identity = await deps.verifyIdToken(idToken);
  } catch (error) {
    if (error instanceof GoogleTokenUnavailableError) {
      return { ok: false, reason: "google_unavailable" };
    }
    return { ok: false, reason: "invalid_token" };
  }
  const nonce = identity.nonce;
  if (nonce === undefined || !nonceMatches(expectedNonce, nonce)) {
    return { ok: false, reason: "nonce" };
  }
  const now = deps.now.getTime();
  if (identity.issuedAt === undefined || identity.issuedAt * 1000 < now - LOGIN_TOKEN_MAX_AGE_MS) {
    return { ok: false, reason: "nonce" };
  }
  if (identity.emailVerified !== true) return { ok: false, reason: "unverified" };

  const email = identity.email ?? "";
  const subjectKey = subjectKeyFor(email, deps.pepper);
  if (identity.hostedDomain !== TEAM_DOMAIN || subjectKey === null || !isTeamEmail(email)) {
    return { ok: false, reason: "domain" };
  }

  try {
    await getDb()
      .collection(COLLECTIONS.loginNonces)
      .doc(sha256Hex(nonce))
      .create({ expiresAt: new Date(now + CONSUMED_NONCE_TTL_MS) });
  } catch (error) {
    if (isAlreadyExists(error)) return { ok: false, reason: "nonce" };
    throw error;
  }

  const member = (await getDb().collection(COLLECTIONS.members).doc(subjectKey).get()).data();
  if (member === undefined) return { ok: false, reason: "not_member", subjectKey };
  if (member.active !== true || !TEAM_ROLES.has(member.role)) {
    return { ok: false, reason: "inactive", subjectKey };
  }
  return { ok: true, subjectKey };
}
