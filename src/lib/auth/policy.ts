import { normalizeEmail } from "@/lib/security/pii";

export const TEAM_DOMAIN = "medere.fr";
export const GUEST_DOMAIN = "novetude.com";

export type Role = "admin" | "editor" | "viewer" | "guest";
export type Action = "read" | "editTargets" | "manageAccess" | "resync" | "viewAudit";

const PERMISSIONS: Record<Role, readonly Action[]> = {
  admin: ["read", "editTargets", "manageAccess", "resync", "viewAudit"],
  editor: ["read", "editTargets"],
  viewer: ["read"],
  guest: ["read"],
};

/** Sur l'e-mail normalisé, la partie après l'unique `@` doit être exactement `domain`. */
function hasExactDomain(email: string, domain: string): boolean {
  const normalized = normalizeEmail(email);
  if (normalized === null) return false;
  return normalized.split("@")[1] === domain;
}

export function isTeamEmail(email: string): boolean {
  return hasExactDomain(email, TEAM_DOMAIN);
}

export function isGuestEmail(email: string): boolean {
  return hasExactDomain(email, GUEST_DOMAIN);
}

export function can(role: Role, action: Action): boolean {
  return PERMISSIONS[role].includes(action);
}
