import "server-only";

/**
 * Protection CSRF des routes qui écrivent : l'en-tête `Origin` doit être **exactement**
 * `appOrigin` (`APP_ORIGIN`, origine nue). Absent, `"null"` ou différent (schéma, hôte,
 * port, casse) → `403` générique. `Referer` n'est jamais consulté.
 */
export function assertSameOrigin(headers: Headers, appOrigin: string): Response | null {
  if (headers.get("origin") === appOrigin) return null;
  return Response.json(
    { message: "Accès refusé." },
    { status: 403, headers: { "Cache-Control": "no-store" } },
  );
}
