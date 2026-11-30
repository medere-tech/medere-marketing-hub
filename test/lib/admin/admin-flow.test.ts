import { describe, expect, it, vi } from "vitest";

import { ADMIN_MESSAGES, submitAdminAction, truncationWarnings } from "@/lib/admin/admin-flow";

function reply(status: number, body: unknown = {}) {
  return Response.json(body, { status });
}

function fakeFetch(answer: Response | Error) {
  return vi.fn<typeof fetch>(async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
}

describe("submitAdminAction", () => {
  it("POST JSON same-origin no-store vers /api/admin/{ressource} ; 200 → ok et message du serveur", async () => {
    const fetchMock = fakeFetch(reply(200, { message: "Membre ajouté." }));
    const body = { action: "add", email: "membre.test@medere.fr", role: "viewer" };

    expect(await submitAdminAction("members", body, { fetch: fetchMock })).toEqual({
      ok: true,
      message: "Membre ajouté.",
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/admin/members", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      credentials: "same-origin",
      cache: "no-store",
    });
  });

  it("refus métier (409) → message du serveur affiché", async () => {
    const answer = reply(409, {
      message: "Impossible : il doit rester au moins un administrateur actif.",
    });

    expect(
      await submitAdminAction("members", { action: "setRole" }, { fetch: fakeFetch(answer) }),
    ).toEqual({
      ok: false,
      message: "Impossible : il doit rester au moins un administrateur actif.",
    });
  });

  it.each<[string, Response | Error, boolean, string]>([
    ["200 sans message", reply(200), true, ADMIN_MESSAGES.saved],
    ["401 sans message", reply(401), false, ADMIN_MESSAGES.sessionExpired],
    ["500 sans message", reply(500), false, ADMIN_MESSAGES.error],
    ["message non chaîne", reply(400, { message: 42 }), false, ADMIN_MESSAGES.error],
    ["message trop long", reply(400, { message: "x".repeat(201) }), false, ADMIN_MESSAGES.error],
    ["corps non JSON", new Response("texte", { status: 502 }), false, ADMIN_MESSAGES.error],
    ["erreur réseau", new Error("réseau"), false, ADMIN_MESSAGES.error],
  ])("%s → message générique", async (_label, answer, ok, message) => {
    expect(await submitAdminAction("guests", {}, { fetch: fakeFetch(answer) })).toEqual({
      ok,
      message,
    });
  });
});

describe("truncationWarnings", () => {
  it("aucune troncature → aucun avertissement", () => {
    expect(truncationWarnings({ members: false, guests: false, sessions: false })).toEqual([]);
  });

  it("chaque troncature → un avertissement explicite", () => {
    expect(truncationWarnings({ members: true, guests: true, sessions: true })).toEqual([
      "Liste des membres incomplète : seuls les 500 premiers sont affichés.",
      "Liste des invités incomplète : seuls les 500 premiers sont affichés.",
      "Décompte des sessions incomplet : seules les 500 premières sont prises en compte.",
    ]);
  });
});
