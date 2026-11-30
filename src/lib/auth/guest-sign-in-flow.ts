/**
 * Logique du formulaire « Invité Novétude » (adresse, puis code), sans DOM ni React : le
 * composant client `src/app/connexion/guest-sign-in.tsx` ne fait que l'appeler. Module
 * importable côté navigateur (pas de `server-only`), testé à 100 %.
 */

const REQUEST_ENDPOINT = "/api/auth/otp/request";
const VERIFY_ENDPOINT = "/api/auth/otp/verify";
const CODE_PATTERN = /^\d{6}$/;

/** Messages génériques : aucun ne dit si l'adresse est invitée ni pourquoi un code est refusé. */
export const GUEST_MESSAGES = {
  sending: "Envoi en cours…",
  codeSent: "Si cette adresse est autorisée, un code vient d'être envoyé.",
  verifying: "Vérification en cours…",
  invalid: "Code invalide ou expiré.",
  rateLimited: "Trop de tentatives. Réessayez plus tard.",
  error: "Une erreur est survenue. Demandez un nouveau code.",
} as const;

export type GuestDeps = { fetch: typeof fetch; navigate: (url: string) => void };

export type RequestCodeResult =
  { status: "code_sent"; message: string } | { status: "rate_limited" | "error"; message: string };

export type VerifyCodeResult =
  { status: "success" } | { status: "invalid" | "rate_limited" | "error"; message: string };

async function postJson(
  deps: Pick<GuestDeps, "fetch">,
  url: string,
  body: object,
): Promise<number | null> {
  try {
    const response = await deps.fetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
      cache: "no-store",
    });
    return response.status;
  } catch {
    return null;
  }
}

/** Code à 6 chiffres : contrôlé avant l'envoi pour ne pas consommer d'essai inutilement. */
export function isPlausibleCode(code: string): boolean {
  return CODE_PATTERN.test(code);
}

/** Demande d'un code : la réponse est la même que l'adresse soit invitée ou non. */
export async function requestGuestCode(
  email: string,
  deps: Pick<GuestDeps, "fetch">,
): Promise<RequestCodeResult> {
  const status = await postJson(deps, REQUEST_ENDPOINT, { email });
  if (status === 200) return { status: "code_sent", message: GUEST_MESSAGES.codeSent };
  if (status === 429) return { status: "rate_limited", message: GUEST_MESSAGES.rateLimited };
  return { status: "error", message: GUEST_MESSAGES.error };
}

/** Vérification du code ; navigation vers `/` au succès (cookie de session posé par la route). */
export async function verifyGuestCode(
  email: string,
  code: string,
  deps: GuestDeps,
): Promise<VerifyCodeResult> {
  if (!isPlausibleCode(code)) return { status: "invalid", message: GUEST_MESSAGES.invalid };
  const status = await postJson(deps, VERIFY_ENDPOINT, { email, code });
  if (status === 200) {
    deps.navigate("/");
    return { status: "success" };
  }
  if (status === 401 || status === 400) {
    return { status: "invalid", message: GUEST_MESSAGES.invalid };
  }
  if (status === 429) return { status: "rate_limited", message: GUEST_MESSAGES.rateLimited };
  return { status: "error", message: GUEST_MESSAGES.error };
}
