import "server-only";

import { generateToken, safeEqualHex } from "@/lib/security/crypto";

/** Cookie du nonce de connexion Google : à usage unique, supprimé à chaque tentative. */
export const LOGIN_NONCE_COOKIE = "__Host-mh_gnonce";
/** Durée de vie du nonce : 10 minutes. */
export const LOGIN_NONCE_TTL_S = 600;

export type LoginNonceCookieAttributes = {
  httpOnly: true;
  secure: true;
  sameSite: "strict";
  path: "/";
  maxAge: number;
};

/**
 * Nonce aléatoire (32 octets, base64url) passé à `google.accounts.id.initialize({ nonce })` et
 * conservé dans un cookie `__Host-` (HttpOnly, Secure, SameSite=Strict, sans Domain) : l'ID token
 * reçu doit porter ce nonce, ce qui empêche son rejeu depuis un autre navigateur.
 */
export function createLoginNonce(): { nonce: string; cookie: LoginNonceCookieAttributes } {
  return {
    nonce: generateToken(),
    cookie: {
      httpOnly: true,
      secure: true,
      sameSite: "strict",
      path: "/",
      maxAge: LOGIN_NONCE_TTL_S,
    },
  };
}

/** Comparaison en temps constant ; `false` si l'un des deux manque ou est vide. */
export function nonceMatches(expected: string | undefined, actual: string | undefined): boolean {
  if (!expected || !actual) return false;
  return safeEqualHex(expected, actual);
}
