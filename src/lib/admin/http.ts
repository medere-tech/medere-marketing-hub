import "server-only";

import type { AdminRefusal, AdminResult } from "@/lib/admin/access";
import { jsonResponse } from "@/lib/http/json-request";

/** Empreinte d'un sujet (cible d'une action) : jamais d'adresse dans une action après la liste. */
export const SUBJECT_KEY_PATTERN = /^[0-9a-f]{64}$/;

type Kind = "member" | "guest";

const STATUS: Record<AdminRefusal, number> = {
  invalid_email: 400,
  not_found: 404,
  exists: 409,
  self: 409,
  last_admin: 409,
  not_inactive: 409,
};

function refusalMessage(reason: AdminRefusal, kind: Kind): string {
  switch (reason) {
    case "invalid_email":
      return kind === "member"
        ? "Adresse refusée : seule une adresse @medere.fr est acceptée."
        : "Adresse refusée : seule une adresse @novetude.com est acceptée.";
    case "not_found":
      return "Accès introuvable.";
    case "exists":
      return "Cette adresse a déjà un accès.";
    case "self":
      return "Vous ne pouvez pas modifier votre propre accès.";
    case "last_admin":
      return "Impossible : il doit rester au moins un administrateur actif.";
    case "not_inactive":
      return kind === "member"
        ? "Désactivez ce membre avant de le supprimer."
        : "Révoquez cet invité avant de le supprimer.";
  }
}

/**
 * Réponse d'une action d'administration. L'écran est réservé à l'admin : les refus métier sont
 * expliqués précisément (dernier admin, adresse refusée…), sans aucun détail technique.
 */
export function adminResponse(result: AdminResult, kind: Kind, successMessage: string): Response {
  if (result.ok) return jsonResponse(200, { message: successMessage });
  return jsonResponse(STATUS[result.reason], { message: refusalMessage(result.reason, kind) });
}
