import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ appendAuditLog: vi.fn() }));
vi.mock("@/lib/audit/log", () => ({ appendAuditLog: mocks.appendAuditLog }));

const { appendAuditLogBestEffort } = await import("@/lib/audit/best-effort");

const T0 = new Date("2026-01-05T08:00:00.000Z");

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("appendAuditLogBestEffort", () => {
  it("écrit l'événement tel quel", async () => {
    mocks.appendAuditLog.mockResolvedValue(undefined);

    await appendAuditLogBestEffort("logout", { subject: "abc" }, T0, "etape");

    expect(mocks.appendAuditLog).toHaveBeenCalledWith("logout", { subject: "abc" }, T0);
  });

  it("échec → ne lève jamais ; console.error à texte fixe (événement, étape), jamais l'erreur", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.appendAuditLog.mockRejectedValue(new Error("panne avec prenom.nom@example.invalid"));

    await expect(
      appendAuditLogBestEffort("login.google.refused", { reason: "domain" }, T0, "google"),
    ).resolves.toBeUndefined();

    expect(consoleError).toHaveBeenCalledWith(
      "Échec d'écriture du journal d'audit.",
      "login.google.refused",
      "google",
    );
    for (const call of consoleError.mock.calls) {
      expect(call.every((arg) => typeof arg === "string")).toBe(true);
      expect(call.join(" ")).not.toContain("@");
    }
  });
});
