/**
 * Cookie de session. Préfixe `__Host-` : le navigateur exige `Secure`, `Path=/`
 * et l'absence d'attribut `Domain` (cookie limité à l'hôte exact).
 */
export const SESSION_COOKIE = "__Host-mh_session";

/** Attributs au format attendu par `cookies().set()` de Next. Jamais de `domain`. */
export type SessionCookieAttributes = {
  httpOnly: true;
  secure: true;
  sameSite: "lax";
  path: "/";
  maxAge: number;
};

/**
 * `maxAge` en secondes, arrondi à l'inférieur (le cookie n'expire jamais après
 * la session) et jamais négatif. L'heure est passée en paramètre.
 */
export function sessionCookieAttributes(expiresAt: Date, now: Date): SessionCookieAttributes {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - now.getTime()) / 1000));
  return { httpOnly: true, secure: true, sameSite: "lax", path: "/", maxAge };
}
