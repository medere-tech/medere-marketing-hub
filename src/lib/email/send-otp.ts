import "server-only";

import { normalizeEmail } from "@/lib/security/pii";

/** API Resend « Send Email » (https://resend.com/docs/api-reference/emails/send-email). */
export const RESEND_ENDPOINT = "https://api.resend.com/emails";
/** Délai maximal de l'appel ; aucune nouvelle tentative. */
export const RESEND_TIMEOUT_MS = 10_000;

const OTP_PATTERN = /^\d{6}$/;

/**
 * Échec d'envoi. Message fixe : ni adresse, ni code, ni clé, ni corps de réponse.
 * `httpStatus` : statut Resend (absent pour une erreur réseau ou un délai dépassé).
 */
export class OtpEmailError extends Error {
  readonly httpStatus?: number;

  constructor(httpStatus?: number) {
    super("échec d'envoi du code par e-mail.");
    this.name = "OtpEmailError";
    if (httpStatus !== undefined) this.httpStatus = httpStatus;
  }
}

/** E-mail en texte seul : pas de HTML, pas de lien, le code n'est jamais dans l'objet. */
export function buildOtpEmail(code: string): { subject: string; text: string } {
  return {
    subject: "Votre code de connexion — Médéré Marketing Hub",
    text:
      `Votre code : ${code}. Il est valable 10 minutes et ne peut servir qu'une fois. ` +
      "Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail.\n\n" +
      "Médéré Marketing Hub",
  };
}

/**
 * Envoie le code via l'API Resend (`fetch` direct, sans dépendance). Le destinataire est
 * toujours l'adresse **normalisée**. Délai de 10 s, aucune nouvelle tentative.
 */
export async function sendOtpEmail(
  to: string,
  code: string,
  deps: { apiKey: string; from: string; fetch?: typeof fetch },
): Promise<void> {
  const recipient = normalizeEmail(to);
  if (recipient === null || !OTP_PATTERN.test(code)) throw new OtpEmailError();
  const { subject, text } = buildOtpEmail(code);
  const doFetch = deps.fetch ?? fetch;

  let response: Response;
  try {
    response = await doFetch(RESEND_ENDPOINT, {
      method: "POST",
      headers: { Authorization: `Bearer ${deps.apiKey}`, "Content-Type": "application/json" },
      body: JSON.stringify({ from: deps.from, to: [recipient], subject, text }),
      signal: AbortSignal.timeout(RESEND_TIMEOUT_MS),
    });
  } catch {
    // Erreur réseau ou délai dépassé : la cause (qui peut citer la requête) n'est pas conservée.
    throw new OtpEmailError();
  }
  if (!response.ok) throw new OtpEmailError(response.status);
}
