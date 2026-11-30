/**
 * Logique de l'écran d'administration des accès, sans DOM ni React : le composant client
 * `src/app/(app)/admin/acces/access-admin.tsx` ne fait que l'appeler. Module importable côté
 * navigateur (pas de `server-only`), testé à 100 %.
 */

export const ADMIN_MESSAGES = {
  saved: "Modification enregistrée.",
  sessionExpired: "Session expirée. Reconnectez-vous.",
  error: "Une erreur est survenue. Réessayez.",
} as const;

/** Taille maximale d'un message serveur repris tel quel à l'écran. */
const MAX_MESSAGE_LENGTH = 200;

export type AdminResource = "members" | "guests";
export type AdminActionResult = { ok: boolean; message: string };

async function serverMessage(response: Response): Promise<string | null> {
  try {
    const body = (await response.json()) as { message?: unknown } | null;
    const message = body?.message;
    return typeof message === "string" && message.length <= MAX_MESSAGE_LENGTH ? message : null;
  } catch {
    return null;
  }
}

/**
 * Envoie une action à `/api/admin/{ressource}` (POST JSON same-origin). Le serveur, réservé à
 * l'admin, renvoie des messages précis (dernier admin, adresse refusée…) : ils sont affichés
 * tels quels ; à défaut, un message générique.
 */
export async function submitAdminAction(
  resource: AdminResource,
  body: object,
  deps: { fetch: typeof fetch },
): Promise<AdminActionResult> {
  let response: Response;
  try {
    response = await deps.fetch(`/api/admin/${resource}`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
      cache: "no-store",
    });
  } catch {
    return { ok: false, message: ADMIN_MESSAGES.error };
  }
  const message = await serverMessage(response);
  if (response.ok) return { ok: true, message: message ?? ADMIN_MESSAGES.saved };
  if (message !== null) return { ok: false, message };
  if (response.status === 401) return { ok: false, message: ADMIN_MESSAGES.sessionExpired };
  return { ok: false, message: ADMIN_MESSAGES.error };
}

/** Avertissements affichés quand une lecture a atteint sa limite : jamais de troncature silencieuse. */
export function truncationWarnings(truncated: {
  members: boolean;
  guests: boolean;
  sessions: boolean;
}): string[] {
  const warnings: string[] = [];
  if (truncated.members) {
    warnings.push("Liste des membres incomplète : seuls les 500 premiers sont affichés.");
  }
  if (truncated.guests) {
    warnings.push("Liste des invités incomplète : seuls les 500 premiers sont affichés.");
  }
  if (truncated.sessions) {
    warnings.push(
      "Décompte des sessions incomplet : seules les 500 premières sont prises en compte.",
    );
  }
  return warnings;
}
