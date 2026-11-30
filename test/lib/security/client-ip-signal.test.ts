import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ appendAuditLogBestEffort: vi.fn() }));
vi.mock("@/lib/audit/best-effort", () => ({
  appendAuditLogBestEffort: mocks.appendAuditLogBestEffort,
}));

const { clientIpFor } = await import("@/lib/security/client-ip-signal");

const T0 = new Date("2026-01-05T08:00:00.000Z");

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
});

describe("clientIpFor", () => {
  it("IP valide → renvoyée, aucun signalement", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

    const ip = await clientIpFor(new Headers({ "x-real-ip": "192.0.2.10" }), "otp.request", T0, {
      VERCEL_ENV: "production",
    });

    expect(ip).toBe("192.0.2.10");
    expect(consoleError).not.toHaveBeenCalled();
    expect(mocks.appendAuditLogBestEffort).not.toHaveBeenCalled();
  });

  it.each([undefined, ""])(
    "unknown hors Vercel (VERCEL_ENV %j) → aucun signalement",
    async (vercelEnv) => {
      const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);

      const ip = await clientIpFor(new Headers(), "google.login", T0, { VERCEL_ENV: vercelEnv });

      expect(ip).toBe("unknown");
      expect(consoleError).not.toHaveBeenCalled();
      expect(mocks.appendAuditLogBestEffort).not.toHaveBeenCalled();
    },
  );

  it("unknown sur Vercel → console.error à texte fixe et audit request.ip_unknown { route }, sans valeur d'en-tête", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const headers = new Headers({ "x-real-ip": "valeur-forgee-par-un-client" });

    const ip = await clientIpFor(headers, "otp.verify", T0, { VERCEL_ENV: "preview" });

    expect(ip).toBe("unknown");
    expect(consoleError).toHaveBeenCalledWith("IP client absente sur Vercel.", "otp.verify");
    expect(mocks.appendAuditLogBestEffort).toHaveBeenCalledWith(
      "request.ip_unknown",
      { route: "otp.verify" },
      T0,
      "ip",
    );
    const printed = JSON.stringify([
      consoleError.mock.calls,
      mocks.appendAuditLogBestEffort.mock.calls,
    ]);
    expect(printed).not.toContain("valeur-forgee");
  });

  it("environnement par défaut : process.env.VERCEL_ENV", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.stubEnv("VERCEL_ENV", "production");

    await clientIpFor(new Headers(), "otp.request", T0);

    expect(mocks.appendAuditLogBestEffort).toHaveBeenCalledTimes(1);
  });
});
