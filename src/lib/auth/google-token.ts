import "server-only";

import { OAuth2Client } from "google-auth-library";

/** Identité extraite d'un ID token Google **déjà vérifié** (signature, exp, iat, iss, aud). */
export type GoogleIdentity = {
  email?: string;
  emailVerified?: boolean;
  hostedDomain?: string;
  nonce?: string;
  /** `iat` du jeton, en secondes depuis l'epoch (fraîcheur contrôlée par `verifyTeamLogin`). */
  issuedAt?: number;
};

/**
 * Émetteurs admis, exactement ceux de la doc Google. La liste par défaut de la bibliothèque
 * ajoute `this.universeDomain` (« googleapis.com », `oauth2client.js:98-102`) : elle n'est
 * donc jamais utilisée.
 */
export const GOOGLE_ISSUERS: readonly string[] = [
  "accounts.google.com",
  "https://accounts.google.com",
];

/** Délai de chaque requête de certificats (gaxios). */
export const CERTS_REQUEST_TIMEOUT_MS = 5000;
/**
 * Délai global de récupération des certificats : la bibliothèque relance jusqu'à 3 fois
 * (`RETRY_CONFIG`, `retry: true`), le délai par requête ne borne donc pas la durée totale.
 */
export const CERTS_DEADLINE_MS = 8000;

/**
 * Jeton refusé. Message fixe : les erreurs de `google-auth-library` peuvent contenir tout le
 * jeton ou sa charge utile (adresse comprise : « No expiration time in token: » +
 * JSON.stringify(payload), « Invalid token signature: » + jwt) ; elles ne sont jamais reprises.
 */
export class GoogleTokenError extends Error {
  constructor() {
    super("ID token Google refusé.");
    this.name = "GoogleTokenError";
  }
}

/** Certificats Google indisponibles (panne, délai dépassé) : distinct d'un jeton refusé. */
export class GoogleTokenUnavailableError extends Error {
  constructor() {
    super("Certificats Google indisponibles.");
    this.name = "GoogleTokenUnavailableError";
  }
}

/** Client OAuth2 configuré : délai de 5 s par requête, émetteurs explicites. */
export function createSharedGoogleClient(): OAuth2Client {
  return new OAuth2Client({
    transporterOptions: { timeout: CERTS_REQUEST_TIMEOUT_MS },
    issuers: [...GOOGLE_ISSUERS],
  });
}

/** Partagé au niveau du module : le cache des certificats (max-age) survit d'une requête à l'autre. */
const sharedClient = createSharedGoogleClient();

function withDeadline<T>(promise: Promise<T>, ms: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(() => reject(new Error("délai dépassé")), ms);
  });
  return Promise.race([promise, deadline]).finally(() => clearTimeout(timer));
}

/**
 * Vérificateur d'ID token Google pour le client OAuth `clientId`. Même déroulé que
 * `OAuth2Client.verifyIdToken` (`verifyIdTokenAsync`, `oauth2client.js:536-542`), en deux temps
 * pour distinguer une panne de Google d'un jeton refusé :
 * 1. certificats (`getFederatedSignonCertsAsync`, avec cache) → sinon `GoogleTokenUnavailableError` ;
 * 2. `verifySignedJwtWithCertsAsync(jeton, certificats, clientId, GOOGLE_ISSUERS)` : signature
 *    (RSA-SHA256, certificat choisi par `kid`), `exp` et `iat` (tolérance de 300 s, durée de vie
 *    de 24 h au plus), émetteur et audience → sinon `GoogleTokenError`.
 * Les contrôles métier (nonce, fraîcheur, `email_verified`, `hd`, domaine, liste blanche) sont
 * faits par `verifyTeamLogin`.
 */
export function createGoogleIdTokenVerifier(
  clientId: string,
  client: OAuth2Client = sharedClient,
): (idToken: string) => Promise<GoogleIdentity> {
  return async (idToken) => {
    let certs;
    try {
      certs = (await withDeadline(client.getFederatedSignonCertsAsync(), CERTS_DEADLINE_MS)).certs;
    } catch {
      throw new GoogleTokenUnavailableError();
    }
    let payload;
    try {
      payload = (
        await client.verifySignedJwtWithCertsAsync(idToken, certs, clientId, [...GOOGLE_ISSUERS])
      ).getPayload();
    } catch {
      throw new GoogleTokenError();
    }
    if (payload === undefined) throw new GoogleTokenError();
    return {
      email: payload.email,
      emailVerified: payload.email_verified,
      hostedDomain: payload.hd,
      nonce: payload.nonce,
      issuedAt: payload.iat,
    };
  };
}
