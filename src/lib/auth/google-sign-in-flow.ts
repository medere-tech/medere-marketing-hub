/**
 * Logique du bouton « Se connecter avec Google » (Google Identity Services), sans DOM ni React :
 * le composant client `src/app/connexion/google-sign-in.tsx` ne fait que l'appeler. Module
 * importable côté navigateur (pas de `server-only`), testé à 100 %.
 */

/** Script officiel GIS (seule origine Google autorisée par la CSP de `/connexion`). */
export const GIS_SCRIPT_URL = "https://accounts.google.com/gsi/client";

const NONCE_ENDPOINT = "/api/auth/google/nonce";
const LOGIN_ENDPOINT = "/api/auth/google";

/** Messages génériques : aucun ne distingue la raison d'un refus. */
export const SIGN_IN_MESSAGES = {
  pending: "Connexion en cours…",
  refused: "Connexion refusée. Utilisez votre compte Google Médéré autorisé.",
  rateLimited: "Trop de tentatives. Réessayez plus tard.",
  error: "Une erreur est survenue. Réessayez.",
  unavailable: "La connexion Google est momentanément indisponible. Rechargez la page.",
} as const;

/** Types minimaux de `google.accounts.id` (aucun paquet @types ajouté). */
export type GisCredentialResponse = { credential?: string };

export type GisIdConfiguration = {
  client_id: string;
  nonce: string;
  callback: (response: GisCredentialResponse) => void | Promise<void>;
  ux_mode: "popup";
  context: "signin";
  auto_select: false;
  use_fedcm_for_button: true;
  button_auto_select: false;
};

export type GisButtonOptions = {
  type: "standard";
  theme: "outline";
  size: "large";
  text: "signin_with";
  shape: "rectangular";
  locale: "fr";
};

export type GoogleAccountsId = {
  initialize(config: GisIdConfiguration): void;
  renderButton(element: HTMLElement, options: GisButtonOptions): void;
};

export const GIS_BUTTON_OPTIONS: GisButtonOptions = {
  type: "standard",
  theme: "outline",
  size: "large",
  text: "signin_with",
  shape: "rectangular",
  locale: "fr",
};

export type SignInDeps = { fetch: typeof fetch; navigate: (url: string) => void };

export type SubmitResult =
  { status: "success" } | { status: "refused" | "rate_limited" | "error"; message: string };

/** Popup, FedCM pour le bouton sous Chrome, aucune connexion automatique, nonce obligatoire. */
export function buildGisConfig(
  clientId: string,
  nonce: string,
  callback: GisIdConfiguration["callback"],
): GisIdConfiguration {
  return {
    client_id: clientId,
    nonce,
    callback,
    ux_mode: "popup",
    context: "signin",
    auto_select: false,
    use_fedcm_for_button: true,
    button_auto_select: false,
  };
}

/** `window.google.accounts.id` s'il est chargé et complet, sinon `undefined`. */
export function readGis(win: unknown): GoogleAccountsId | undefined {
  const id = (win as { google?: { accounts?: { id?: Partial<GoogleAccountsId> } } } | null)?.google
    ?.accounts?.id;
  if (typeof id?.initialize !== "function" || typeof id.renderButton !== "function") {
    return undefined;
  }
  return id as GoogleAccountsId;
}

/** Nonce de connexion (cookie posé par le serveur) ; `null` en cas d'échec. */
export async function fetchLoginNonce(deps: Pick<SignInDeps, "fetch">): Promise<string | null> {
  try {
    const response = await deps.fetch(NONCE_ENDPOINT, {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    });
    if (!response.ok) return null;
    const body = (await response.json()) as { nonce?: unknown } | null;
    return typeof body?.nonce === "string" && body.nonce !== "" ? body.nonce : null;
  } catch {
    return null;
  }
}

/** Envoie l'ID token au serveur et traduit la réponse en résultat générique. */
export async function submitGoogleCredential(
  credential: string,
  deps: Pick<SignInDeps, "fetch">,
): Promise<SubmitResult> {
  let response: Response;
  try {
    response = await deps.fetch(LOGIN_ENDPOINT, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential }),
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return { status: "error", message: SIGN_IN_MESSAGES.error };
  }
  if (response.ok) return { status: "success" };
  if (response.status === 403) return { status: "refused", message: SIGN_IN_MESSAGES.refused };
  if (response.status === 429) {
    return { status: "rate_limited", message: SIGN_IN_MESSAGES.rateLimited };
  }
  return { status: "error", message: SIGN_IN_MESSAGES.error };
}

/** Traite la réponse du bouton GIS : envoi au serveur, puis navigation vers `/` au succès. */
export async function completeSignIn(
  response: GisCredentialResponse,
  deps: SignInDeps,
): Promise<SubmitResult> {
  if (!response.credential) return { status: "error", message: SIGN_IN_MESSAGES.error };
  const result = await submitGoogleCredential(response.credential, deps);
  if (result.status === "success") deps.navigate("/");
  return result;
}

/**
 * Prépare le bouton : nonce, `initialize`, `renderButton`. Après un échec, le nonce (à usage
 * unique, supprimé par le serveur) est renouvelé et le bouton réinitialisé.
 */
export async function startGoogleSignIn(params: {
  clientId: string;
  element: HTMLElement;
  gis: GoogleAccountsId | undefined;
  deps: SignInDeps;
  onStatus: (message: string) => void;
  onError: (message: string) => void;
}): Promise<void> {
  const { gis } = params;
  if (gis === undefined) {
    params.onError(SIGN_IN_MESSAGES.unavailable);
    return;
  }
  const nonce = await fetchLoginNonce(params.deps);
  if (nonce === null) {
    params.onError(SIGN_IN_MESSAGES.unavailable);
    return;
  }
  gis.initialize(
    buildGisConfig(params.clientId, nonce, async (response) => {
      params.onStatus(SIGN_IN_MESSAGES.pending);
      const result = await completeSignIn(response, params.deps);
      if (result.status === "success") return;
      params.onStatus("");
      params.onError(result.message);
      await startGoogleSignIn(params);
    }),
  );
  gis.renderButton(params.element, GIS_BUTTON_OPTIONS);
}
