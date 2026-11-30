import { cookies } from "next/headers";

import { createLoginNonce, LOGIN_NONCE_COOKIE } from "@/lib/auth/login-nonce";
import { jsonResponse } from "@/lib/http/json-request";

/**
 * Nonce de connexion Google : posé dans le cookie `__Host-mh_gnonce` (10 min) et renvoyé au
 * bouton, qui le passe à `google.accounts.id.initialize({ nonce })`. Une route, et non la page,
 * parce qu'un Server Component ne peut pas poser de cookie.
 * `Sec-Fetch-Site` présent et différent de `same-origin` (navigation forcée depuis un autre site,
 * qui remplacerait le nonce d'un utilisateur en cours de connexion) → 403, aucun cookie.
 */
export async function GET(request: Request): Promise<Response> {
  const site = request.headers.get("sec-fetch-site");
  if (site !== null && site !== "same-origin") {
    return jsonResponse(403, { message: "Accès refusé." });
  }
  const { nonce, cookie } = createLoginNonce();
  (await cookies()).set(LOGIN_NONCE_COOKIE, nonce, cookie);
  return jsonResponse(200, { nonce });
}
