import { cookies } from "next/headers";
import { z } from "zod";

import { SESSION_COOKIE, sessionCookieAttributes } from "@/lib/auth/cookie";
import { verifyOtp } from "@/lib/auth/otp";
import { jsonResponse, readJsonBody } from "@/lib/http/json-request";
import { clientIpFor } from "@/lib/security/client-ip-signal";
import { getEnv } from "@/lib/security/env";
import { createUpstashStore } from "@/lib/security/rate-limit-upstash";
import { assertSameOrigin } from "@/lib/security/same-origin";

const VerifyBody = z.strictObject({
  email: z.string().max(254),
  code: z.string().regex(/^\d{6}$/),
});

const ERROR_MESSAGE = "Une erreur est survenue. Demandez un nouveau code.";

/** Vérification du code invité ; succès → cookie de session (T6) posé ici. */
export async function POST(request: Request): Promise<Response> {
  try {
    const env = getEnv();
    const forbidden = assertSameOrigin(request.headers, env.APP_ORIGIN);
    if (forbidden) return forbidden;
    const body = await readJsonBody(request, VerifyBody);
    if (!body.ok) return body.response;

    const now = new Date();
    const ip = await clientIpFor(request.headers, "otp.verify", now);
    const result = await verifyOtp(body.data.email, body.data.code, ip, now, {
      pepper: env.PII_PEPPER,
      limitStore: createUpstashStore({
        url: env.UPSTASH_REDIS_REST_URL,
        token: env.UPSTASH_REDIS_REST_TOKEN,
      }),
    });
    if (result.ok) {
      (await cookies()).set(
        SESSION_COOKIE,
        result.token,
        // Max-Age = échéance absolue : le cookie n’est jamais reposé ensuite.
        sessionCookieAttributes(result.absoluteExpiresAt, now),
      );
      return jsonResponse(200, { message: "Connexion réussie." });
    }
    if (result.reason === "rate_limited") {
      return jsonResponse(
        429,
        { message: "Trop de tentatives. Réessayez plus tard." },
        { "Retry-After": String(result.retryAfterS) },
      );
    }
    if (result.reason === "invalid") {
      return jsonResponse(401, { message: "Code invalide ou expiré." });
    }
    return jsonResponse(500, { message: ERROR_MESSAGE });
  } catch {
    // Jamais l'objet d'erreur : il peut contenir l'adresse ou un secret.
    console.error("Erreur de la route de vérification de code.");
    return jsonResponse(500, { message: ERROR_MESSAGE });
  }
}
