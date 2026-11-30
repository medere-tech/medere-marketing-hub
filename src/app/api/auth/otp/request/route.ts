import { after } from "next/server";
import { z } from "zod";

import { requestOtp } from "@/lib/auth/otp";
import { sendOtpEmail } from "@/lib/email/send-otp";
import { jsonResponse, readJsonBody } from "@/lib/http/json-request";
import { clientIpFor } from "@/lib/security/client-ip-signal";
import { getEnv } from "@/lib/security/env";
import { createUpstashStore } from "@/lib/security/rate-limit-upstash";
import { assertSameOrigin } from "@/lib/security/same-origin";

/**
 * Pire cas : 3 limites × 2 requêtes Upstash × 2 s avant la réponse, puis Firestore et
 * Resend (10 s) dans `after()`, qui s'exécute dans la limite de cette durée.
 */
export const maxDuration = 30;

const RequestBody = z.strictObject({ email: z.string().max(254) });

/**
 * Demande de code invité. Réponse identique (corps, statut, travail avant réponse) que
 * l'adresse soit invitée, révoquée, inconnue, hors domaine ou invalide ; 429 sur toute limite.
 */
export async function POST(request: Request): Promise<Response> {
  try {
    const env = getEnv();
    const forbidden = assertSameOrigin(request.headers, env.APP_ORIGIN);
    if (forbidden) return forbidden;
    const body = await readJsonBody(request, RequestBody);
    if (!body.ok) return body.response;

    const now = new Date();
    const ip = await clientIpFor(request.headers, "otp.request", now);
    const result = await requestOtp(body.data.email, ip, now, {
      pepper: env.PII_PEPPER,
      limitStore: createUpstashStore({
        url: env.UPSTASH_REDIS_REST_URL,
        token: env.UPSTASH_REDIS_REST_TOKEN,
      }),
      sendOtpEmail: (to, code) =>
        sendOtpEmail(to, code, { apiKey: env.RESEND_API_KEY, from: env.RESEND_FROM }),
      schedule: (task) => after(task),
    });
    if (result.outcome === "rate_limited") {
      return jsonResponse(
        429,
        { message: "Trop de demandes. Réessayez plus tard." },
        { "Retry-After": String(result.retryAfterS) },
      );
    }
    return jsonResponse(200, {
      message: "Si cette adresse est autorisée, un code vient d'être envoyé.",
    });
  } catch {
    // Jamais l'objet d'erreur : il peut contenir l'adresse ou un secret.
    console.error("Erreur de la route de demande de code.");
    return jsonResponse(500, { message: "Une erreur est survenue." });
  }
}
