import "server-only";

import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { cache } from "react";

import { type AccessGranted, resolveAccess, resolveIdentity } from "@/lib/auth/access";
import { SESSION_COOKIE } from "@/lib/auth/cookie";
import type { Action } from "@/lib/auth/policy";
import { jsonResponse } from "@/lib/http/json-request";

/**
 * Identité mémorisée pour **une seule requête** de rendu (`React.cache`) : le layout et la page
 * appellent tous deux la garde, une seule lecture Firestore. La clé est le jeton seul (une
 * chaîne) ; `React.cache` est « scoped to the current request only. Each request gets its own
 * memoization scope with no sharing between requests »
 * (`node_modules/next/dist/docs/01-app/01-getting-started/06-fetching-data.md:604`).
 */
const identityForRequest = cache((token: string | undefined) => resolveIdentity(token, new Date()));

async function sessionToken(): Promise<string | undefined> {
  return (await cookies()).get(SESSION_COOKIE)?.value;
}

function granted(access: AccessGranted): AccessGranted {
  return { session: access.session, role: access.role, email: access.email };
}

/**
 * Garde des pages et layouts protégés (à appeler dans **chaque** page : un layout seul ne
 * protège pas les segments qu'il contient). Sans session valide, sujet inactif ou erreur →
 * `redirect("/connexion")` ; rôle insuffisant → `notFound()`. Jamais d'erreur 500.
 */
export async function requireSession(action: Action = "read"): Promise<AccessGranted> {
  const access = resolveAccess(await identityForRequest(await sessionToken()), action);
  if (access.ok) return granted(access);
  if (access.reason === "forbidden") notFound();
  redirect("/connexion");
}

/** Identité si une session valide existe (page `/connexion`), sinon `null`. */
export async function getOptionalSession(): Promise<AccessGranted | null> {
  const identity = await identityForRequest(await sessionToken());
  return identity.ok ? granted(identity) : null;
}

/**
 * Garde des Route Handlers protégés, à appeler avant tout traitement (et après
 * `assertSameOrigin` pour une méthode autre que GET). Un Route Handler n'est pas un rendu React :
 * pas de mémorisation, chaque appel est résolu. Sans session valide, sujet inactif ou erreur →
 * `401` ; rôle insuffisant → `403` ; messages génériques, `no-store`.
 */
export async function requireApiSession(action: Action): Promise<AccessGranted | Response> {
  const access = resolveAccess(await resolveIdentity(await sessionToken(), new Date()), action);
  if (access.ok) return granted(access);
  if (access.reason === "forbidden") return jsonResponse(403, { message: "Accès refusé." });
  return jsonResponse(401, { message: "Authentification requise." });
}
