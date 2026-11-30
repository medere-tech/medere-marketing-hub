import { isValidElement, type ReactElement, type ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ACTOR = "a".repeat(64);

const mocks = vi.hoisted(() => ({ requireSession: vi.fn(), listAccess: vi.fn() }));
vi.mock("@/lib/auth/require", () => ({ requireSession: mocks.requireSession }));
vi.mock("@/lib/admin/access", () => ({ listAccess: mocks.listAccess }));

const { default: AdminAccessPage } = await import("@/app/(app)/admin/acces/page");
const { AccessAdmin } = await import("@/app/(app)/admin/acces/access-admin");

/** Cherche un élément (par type ou par prédicat sur ses props) dans l'arbre rendu, sans DOM. */
function find(node: ReactNode, match: unknown): ReactElement<Record<string, unknown>> | null {
  if (Array.isArray(node)) {
    for (const child of node) {
      const found = find(child, match);
      if (found) return found;
    }
    return null;
  }
  if (!isValidElement<Record<string, unknown>>(node)) return null;
  if (typeof match === "function" && !("prototype" in match && match.prototype)) {
    if ((match as (props: Record<string, unknown>) => boolean)(node.props)) return node;
  } else if (node.type === match) {
    return node;
  }
  return find(node.props.children as ReactNode, match);
}

const EMPTY = {
  members: [],
  guests: [],
  truncated: { members: false, guests: false, sessions: false },
};

beforeEach(() => {
  mocks.requireSession.mockResolvedValue({ session: { subjectKey: ACTOR }, role: "admin" });
  mocks.listAccess.mockResolvedValue(EMPTY);
});

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

describe("/admin/acces", () => {
  it("garde manageAccess appelée avant toute lecture ; non-admin → notFound, aucune lecture", async () => {
    mocks.requireSession.mockRejectedValue(new Error("NOT_FOUND"));

    await expect(AdminAccessPage()).rejects.toThrow("NOT_FOUND");
    expect(mocks.requireSession).toHaveBeenCalledWith("manageAccess");
    expect(mocks.listAccess).not.toHaveBeenCalled();
  });

  it("liste tronquée → avertissements explicites transmis à l'écran", async () => {
    mocks.listAccess.mockResolvedValue({
      ...EMPTY,
      truncated: { members: true, guests: false, sessions: true },
    });

    const admin = find(await AdminAccessPage(), AccessAdmin);

    expect(admin?.props.warnings).toEqual([
      "Liste des membres incomplète : seuls les 500 premiers sont affichés.",
      "Décompte des sessions incomplet : seules les 500 premières sont prises en compte.",
    ]);
  });

  it("ligne de l'admin connecté marquée self (aucune action sur soi-même)", async () => {
    mocks.listAccess.mockResolvedValue({
      ...EMPTY,
      members: [
        {
          subjectKey: ACTOR,
          email: "admin.test@medere.fr",
          role: "admin",
          active: true,
          activeSessions: 1,
          lastSeenAt: null,
        },
        {
          subjectKey: "b".repeat(64),
          email: "membre.test@medere.fr",
          role: "viewer",
          active: false,
          activeSessions: 0,
          lastSeenAt: new Date("2026-01-05T08:00:00Z"),
        },
      ],
      guests: [
        {
          subjectKey: "c".repeat(64),
          email: "invite.test@novetude.com",
          status: "revoked",
          activeSessions: 0,
          lastSeenAt: null,
        },
      ],
    });

    const admin = find(await AdminAccessPage(), AccessAdmin);
    const members = admin?.props.members as Array<Record<string, unknown>>;
    const guests = admin?.props.guests as Array<Record<string, unknown>>;

    expect(members.map((row) => [row.self, row.roleLabel, row.statusLabel])).toEqual([
      [true, "administrateur", "actif"],
      [false, "lecteur", "désactivé"],
    ]);
    expect(members[0]?.lastSeenLabel).toBe("—");
    expect(guests.map((row) => [row.statusLabel, row.active])).toEqual([["révoqué", false]]);
    expect(admin?.props.warnings).toEqual([]);
  });

  it("lecture en échec → message d'indisponibilité, console.error à texte fixe", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.listAccess.mockRejectedValue(new Error("panne avec admin.test@medere.fr"));

    const page = await AdminAccessPage();

    expect(find(page, AccessAdmin)).toBeNull();
    const alert = find(page, (props: Record<string, unknown>) => props.role === "alert");
    expect(String(alert?.props.children)).toContain("momentanément indisponible");
    expect(consoleError).toHaveBeenCalledWith("Erreur de lecture des accès.");
  });
});
