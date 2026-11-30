import { cookies } from "next/headers";
import { z } from "zod";

import { appendAuditLogBestEffort } from "@/lib/audit/best-effort";
import type { AuditPayload } from "@/lib/audit/log";
import { SESSION_COOKIE, sessionCookieAttributes } from "@/lib/auth/cookie";
import { verifyTeamLogin } from "@/lib/auth/google";
import { createGoogleIdTokenVerifier } from "@/lib/auth/google-token";
import { createLoginNonce, LOGIN_NONCE_COOKIE } from "@/lib/auth/login-nonce";
import { createSession } from "@/lib/auth/session";
import { jsonResponse, readJsonBody } from "@/lib/http/json-request";
import { getEnv } from "@/lib/security/env";
import { clientIpFor } from "@/lib/security/client-ip-signal";
import { checkLimit } from "@/lib/security/rate-limit";
import { createUpstashStore } from "@/lib/security/rate-limit-upstash";
import { assertSameOrigin } from "@/lib/security/same-origin";

/** Un ID token Google fait de l'ordre de 1 à 1,6 Ko : 4 Ko pour cette route. */
const MAX_BODY_BYTES = 4096;

const LoginBody = z.strictObject({ credential: z.string().min(1).max(MAX_BODY_BYTES) });

const REFUSED = { message: "Accès refusé." };

/**
 * Pire cas : limite `googleLoginIp` (2 requêtes Upstash × 2 s), certificats Google (délai global
 * de 8 s, seulement si le cache a expiré), puis Firestore (consommation du nonce, membre,
 * session, audit), avec une marge.
 */
export const maxDuration = 30;

/**
 * Connexion équipe par Google Identity Services. Ordre : origine ; corps ; limite
 * `googleLoginIp` **avant** toute vérification du jeton ; cookie de nonce lu puis supprimé ;
 * `verifyTeamLogin` (qui consomme le nonce côté serveur) ; session équipe et cookie. Tout refus →
 * le même 403 générique ; certificats Google indisponibles → 503 générique.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const env = getEnv();
    const forbidden = assertSameOrigin(request.headers, env.APP_ORIGIN);
    if (forbidden) return forbidden;
    const body = await readJsonBody(request, LoginBody, { maxBytes: MAX_BODY_BYTES });
    if (!body.ok) return body.response;

    const now = new Date();
    const ip = await clientIpFor(request.headers, "google.login", now);
    const limit = await checkLimit("googleLoginIp", ip, now, {
      store: createUpstashStore({
        url: env.UPSTASH_REDIS_REST_URL,
        token: env.UPSTASH_REDIS_REST_TOKEN,
      }),
      pepper: env.PII_PEPPER,
    });
    if (limit.degraded) {
      await appendAuditLogBestEffort(
        "ratelimit.degraded",
        { limit: "googleLoginIp" },
        now,
        "limits",
      );
    }
    if (!limit.allowed) {
      return jsonResponse(
        429,
        { message: "Trop de tentatives. Réessayez plus tard." },
        { "Retry-After": String(limit.retryAfterS) },
      );
    }

    const cookieStore = await cookies();
    const expectedNonce = cookieStore.get(LOGIN_NONCE_COOKIE)?.value;
    // Suppression d'un cookie __Host- : mêmes attributs (Secure, Path=/), Max-Age 0.
    cookieStore.set(LOGIN_NONCE_COOKIE, "", { ...createLoginNonce().cookie, maxAge: 0 });

    const result = await verifyTeamLogin(body.data.credential, expectedNonce, {
      verifyIdToken: createGoogleIdTokenVerifier(env.GOOGLE_CLIENT_ID),
      pepper: env.PII_PEPPER,
      now,
    });
    if (!result.ok) {
      const payload: AuditPayload =
        result.reason === "not_member" || result.reason === "inactive"
          ? { reason: result.reason, subject: result.subjectKey }
          : { reason: result.reason };
      await appendAuditLogBestEffort("login.google.refused", payload, now, "google");
      if (result.reason === "google_unavailable") {
        return jsonResponse(503, { message: "Service momentanément indisponible." });
      }
      return jsonResponse(403, REFUSED);
    }

    const session = await createSession(
      { subjectType: "member", subjectKey: result.subjectKey },
      now,
    );
    // Max-Age = échéance absolue (création + 90 j) : le cookie n’est jamais reposé ensuite ;
    // l’inactivité de 30 jours est appliquée en base.
    cookieStore.set(
      SESSION_COOKIE,
      session.token,
      sessionCookieAttributes(session.absoluteExpiresAt, now),
    );
    await appendAuditLogBestEffort(
      "login.google.success",
      { subject: result.subjectKey },
      now,
      "google",
    );
    return jsonResponse(200, { message: "Connexion réussie." });
  } catch {
    // Jamais l'objet d'erreur : il peut contenir l'adresse, le jeton ou un secret.
    console.error("Erreur de la route de connexion Google.");
    return jsonResponse(500, { message: "Une erreur est survenue." });
  }
}
