import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { postJson, TEST_ENV } from "../auth/otp/route-helpers";

const ACTOR = "a".repeat(64);
const TARGET = "b".repeat(64);

const mocks = vi.hoisted(() => ({
  getEnv: vi.fn(),
  requireApiSession: vi.fn(),
  addMember: vi.fn(),
  setMemberRole: vi.fn(),
  setMemberActive: vi.fn(),
  deleteMember: vi.fn(),
  inviteGuest: vi.fn(),
  revokeGuest: vi.fn(),
  reinviteGuest: vi.fn(),
  deleteGuest: vi.fn(),
  revokeSubjectSessions: vi.fn(),
}));
vi.mock("@/lib/security/env", () => ({ getEnv: mocks.getEnv }));
vi.mock("@/lib/auth/require", () => ({ requireApiSession: mocks.requireApiSession }));
vi.mock("@/lib/admin/access", () => ({
  addMember: mocks.addMember,
  setMemberRole: mocks.setMemberRole,
  setMemberActive: mocks.setMemberActive,
  deleteMember: mocks.deleteMember,
  inviteGuest: mocks.inviteGuest,
  revokeGuest: mocks.revokeGuest,
  reinviteGuest: mocks.reinviteGuest,
  deleteGuest: mocks.deleteGuest,
  revokeSubjectSessions: mocks.revokeSubjectSessions,
}));

const members = await import("@/app/api/admin/members/route");
const guests = await import("@/app/api/admin/guests/route");

const ROUTES = [
  {
    name: "members",
    path: "/api/admin/members",
    POST: members.POST,
    sample: { action: "revokeSessions", subjectKey: TARGET },
  },
  {
    name: "guests",
    path: "/api/admin/guests",
    POST: guests.POST,
    sample: { action: "revokeSessions", subjectKey: TARGET },
  },
] as const;

const CTX = { actor: ACTOR, now: expect.any(Date), pepper: TEST_ENV.PII_PEPPER };

async function expectJson(response: Response, status: number, body: unknown) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual(body);
}

beforeEach(() => {
  mocks.getEnv.mockReturnValue(TEST_ENV);
  mocks.requireApiSession.mockResolvedValue({
    session: { subjectKey: ACTOR, subjectType: "member" },
    role: "admin",
    email: "admin.test@medere.fr",
  });
  for (const fn of [
    mocks.addMember,
    mocks.setMemberRole,
    mocks.setMemberActive,
    mocks.deleteMember,
    mocks.inviteGuest,
    mocks.revokeGuest,
    mocks.reinviteGuest,
    mocks.deleteGuest,
    mocks.revokeSubjectSessions,
  ]) {
    fn.mockResolvedValue({ ok: true });
  }
});

afterEach(() => {
  vi.resetAllMocks();
  vi.restoreAllMocks();
});

describe.each(ROUTES)("POST $path : contrôles communs", ({ path, POST, sample }) => {
  it("Origin absent → 403, la garde de session n'est même pas appelée", async () => {
    const request = new Request(`${TEST_ENV.APP_ORIGIN}${path}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify(sample),
    });

    await expectJson(await POST(request), 403, { message: "Accès refusé." });
    expect(mocks.requireApiSession).not.toHaveBeenCalled();
  });

  it("autre origine → 403", async () => {
    const response = await POST(postJson(path, sample, { origin: "https://evil.example.invalid" }));

    await expectJson(response, 403, { message: "Accès refusé." });
  });

  it("garde manageAccess appelée ; non-admin ou invité → la réponse 403 de la garde, aucune action", async () => {
    mocks.requireApiSession.mockResolvedValue(
      Response.json(
        { message: "Accès refusé." },
        { status: 403, headers: { "Cache-Control": "no-store" } },
      ),
    );

    await expectJson(await POST(postJson(path, sample)), 403, { message: "Accès refusé." });
    expect(mocks.requireApiSession).toHaveBeenCalledWith("manageAccess");
    expect(mocks.revokeSubjectSessions).not.toHaveBeenCalled();
  });

  it("sans session → la réponse 401 de la garde", async () => {
    mocks.requireApiSession.mockResolvedValue(
      Response.json(
        { message: "Authentification requise." },
        { status: 401, headers: { "Cache-Control": "no-store" } },
      ),
    );

    await expectJson(await POST(postJson(path, sample)), 401, {
      message: "Authentification requise.",
    });
  });

  it("Content-Type non JSON → 415", async () => {
    const response = await POST(postJson(path, sample, { "content-type": "text/plain" }));

    await expectJson(response, 415, { message: "Type de contenu non pris en charge." });
  });

  it("corps > 2 Ko → 413", async () => {
    await expectJson(await POST(postJson(path, sample, { "content-length": "4096" })), 413, {
      message: "Requête trop volumineuse.",
    });
  });

  it.each<[string, unknown]>([
    ["action inconnue", { action: "drop", subjectKey: TARGET }],
    ["clé en plus", { action: "revokeSessions", subjectKey: TARGET, extra: 1 }],
    ["subjectKey mal formé", { action: "revokeSessions", subjectKey: "x".repeat(64) }],
    ["subjectKey absent", { action: "revokeSessions" }],
  ])("%s → 400", async (_label, body) => {
    await expectJson(await POST(postJson(path, body)), 400, { message: "Requête invalide." });
  });

  it("revokeSessions → sessions fermées sans désactivation, 200", async () => {
    await expectJson(await POST(postJson(path, sample)), 200, { message: "Sessions fermées." });
    expect(mocks.revokeSubjectSessions).toHaveBeenCalledWith(
      path.endsWith("members") ? "member" : "guest",
      TARGET,
      CTX,
    );
  });

  it("erreur inattendue → 500 générique, console.error à texte fixe", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.revokeSubjectSessions.mockRejectedValue(new Error("panne avec x@medere.fr"));

    await expectJson(await POST(postJson(path, sample)), 500, {
      message: "Une erreur est survenue.",
    });
    expect(consoleError).toHaveBeenCalledWith("Erreur de la route d'administration des accès.");
  });

  it.each<[string, number, string | RegExp]>([
    ["not_found", 404, "Accès introuvable."],
    ["exists", 409, "Cette adresse a déjà un accès."],
  ])("refus %s → %s", async (reason, status, message) => {
    mocks.revokeSubjectSessions.mockResolvedValue({ ok: false, reason });

    await expectJson(await POST(postJson(path, sample)), status, { message });
  });
});

describe("POST /api/admin/members : actions", () => {
  const post = (body: unknown) => members.POST(postJson("/api/admin/members", body));

  it("add → addMember(email brut, rôle, ctx), 200", async () => {
    await expectJson(
      await post({ action: "add", email: "Membre.Test@medere.fr", role: "editor" }),
      200,
      {
        message: "Membre ajouté.",
      },
    );
    expect(mocks.addMember).toHaveBeenCalledWith("Membre.Test@medere.fr", "editor", CTX);
  });

  it.each<[string, unknown]>([
    ["rôle guest interdit", { action: "add", email: "x@medere.fr", role: "guest" }],
    ["email > 254", { action: "add", email: `${"x".repeat(250)}@medere.fr`, role: "viewer" }],
    ["active non booléen", { action: "setActive", subjectKey: TARGET, active: "false" }],
  ])("%s → 400", async (_label, body) => {
    await expectJson(await post(body), 400, { message: "Requête invalide." });
  });

  it("setRole → setMemberRole, 200", async () => {
    await expectJson(await post({ action: "setRole", subjectKey: TARGET, role: "viewer" }), 200, {
      message: "Rôle modifié.",
    });
    expect(mocks.setMemberRole).toHaveBeenCalledWith(TARGET, "viewer", CTX);
  });

  it.each<[boolean, string]>([
    [false, "Membre désactivé ; ses sessions ont été fermées."],
    [true, "Membre réactivé."],
  ])("setActive %s → setMemberActive, 200", async (active, message) => {
    await expectJson(await post({ action: "setActive", subjectKey: TARGET, active }), 200, {
      message,
    });
    expect(mocks.setMemberActive).toHaveBeenCalledWith(TARGET, active, CTX);
  });

  it("delete → deleteMember, 200", async () => {
    await expectJson(await post({ action: "delete", subjectKey: TARGET }), 200, {
      message: "Membre supprimé définitivement.",
    });
    expect(mocks.deleteMember).toHaveBeenCalledWith(TARGET, CTX);
  });

  it.each<[string, number, string]>([
    ["invalid_email", 400, "Adresse refusée : seule une adresse @medere.fr est acceptée."],
    ["self", 409, "Vous ne pouvez pas modifier votre propre accès."],
    ["last_admin", 409, "Impossible : il doit rester au moins un administrateur actif."],
    ["not_inactive", 409, "Désactivez ce membre avant de le supprimer."],
  ])("refus %s → %s", async (reason, status, message) => {
    mocks.setMemberRole.mockResolvedValue({ ok: false, reason });

    await expectJson(
      await post({ action: "setRole", subjectKey: TARGET, role: "viewer" }),
      status,
      {
        message,
      },
    );
  });
});

describe("POST /api/admin/guests : actions", () => {
  const post = (body: unknown) => guests.POST(postJson("/api/admin/guests", body));

  it("invite → inviteGuest, 200", async () => {
    await expectJson(await post({ action: "invite", email: "invite.test@novetude.com" }), 200, {
      message: "Invitation enregistrée.",
    });
    expect(mocks.inviteGuest).toHaveBeenCalledWith("invite.test@novetude.com", CTX);
  });

  it("revoke → revokeGuest, 200", async () => {
    await expectJson(await post({ action: "revoke", subjectKey: TARGET }), 200, {
      message: "Invité révoqué ; ses sessions ont été fermées.",
    });
    expect(mocks.revokeGuest).toHaveBeenCalledWith(TARGET, CTX);
  });

  it("reinvite par empreinte → reinviteGuest, 200 ; aucune adresse dans le corps", async () => {
    await expectJson(await post({ action: "reinvite", subjectKey: TARGET }), 200, {
      message: "Invité réactivé ; ses anciennes sessions ont été fermées.",
    });
    expect(mocks.reinviteGuest).toHaveBeenCalledWith(TARGET, CTX);
    expect(mocks.inviteGuest).not.toHaveBeenCalled();
  });

  it("reinvite avec une adresse au lieu de l’empreinte → 400", async () => {
    await expectJson(await post({ action: "reinvite", email: "invite.test@novetude.com" }), 400, {
      message: "Requête invalide.",
    });
  });

  it("delete → deleteGuest, 200", async () => {
    await expectJson(await post({ action: "delete", subjectKey: TARGET }), 200, {
      message: "Invité supprimé définitivement.",
    });
    expect(mocks.deleteGuest).toHaveBeenCalledWith(TARGET, CTX);
  });

  it.each<[string, number, string]>([
    ["invalid_email", 400, "Adresse refusée : seule une adresse @novetude.com est acceptée."],
    ["not_inactive", 409, "Révoquez cet invité avant de le supprimer."],
  ])("refus %s → %s", async (reason, status, message) => {
    mocks.inviteGuest.mockResolvedValue({ ok: false, reason });

    await expectJson(await post({ action: "invite", email: "x@novetude.com" }), status, {
      message,
    });
  });

  it("action de membre envoyée aux invités (setRole) → 400", async () => {
    await expectJson(await post({ action: "setRole", subjectKey: TARGET, role: "admin" }), 400, {
      message: "Requête invalide.",
    });
  });
});
