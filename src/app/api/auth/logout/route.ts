import { cookies } from "next/headers";

import { appendAuditLogBestEffort } from "@/lib/audit/best-effort";
import { endSession } from "@/lib/auth/access";
import { SESSION_COOKIE } from "@/lib/auth/cookie";
import { jsonResponse } from "@/lib/http/json-request";
import { getEnv } from "@/lib/security/env";
import { assertSameOrigin } from "@/lib/security/same-origin";

/** Suppression d'un cookie `__Host-` : mêmes attributs que lors de sa pose, `Max-Age` 0. */
const CLEARED_SESSION_COOKIE = {
  httpOnly: true,
  secure: true,
  sameSite: "lax",
  path: "/",
  maxAge: 0,
} as const;

function redirectToLogin(): Response {
  return new Response(null, {
    status: 303,
    headers: { Location: "/connexion", "Cache-Control": "no-store" },
  });
}

/**
 * Déconnexion, appelée par un formulaire HTML (`POST`, sans JavaScript). Origine exacte exigée ;
 * session révoquée en base ; cookie effacé **dans tous les cas** ; audit `logout { subject }` ;
 * `303` vers `/connexion`. Membre et invité : même déroulé.
 */
export async function POST(request: Request): Promise<Response> {
  let env;
  try {
    env = getEnv();
  } catch {
    console.error("Erreur de la route de déconnexion.");
    return jsonResponse(500, { message: "Une erreur est survenue." });
  }
  const forbidden = assertSameOrigin(request.headers, env.APP_ORIGIN);
  if (forbidden) return forbidden;

  const now = new Date();
  const cookieStore = await cookies();
  const token = cookieStore.get(SESSION_COOKIE)?.value;
  cookieStore.set(SESSION_COOKIE, "", CLEARED_SESSION_COOKIE);
  try {
    const subject = await endSession(token, now);
    if (subject !== null) {
      await appendAuditLogBestEffort("logout", { subject }, now, "logout");
    }
  } catch {
    // Jamais l'objet d'erreur. Le cookie est déjà effacé côté navigateur.
    console.error("Erreur de la route de déconnexion.");
  }
  return redirectToLogin();
}
