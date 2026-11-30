import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { TEST_ENV } from "./otp/route-helpers";

const SUBJECT = "a".repeat(64);
const TOKEN = "S".repeat(43);

const mocks = vi.hoisted(() => ({
  cookieValue: undefined as string | undefined,
  cookieSet: vi.fn(),
  getEnv: vi.fn(),
  endSession: vi.fn(),
  appendAuditLog: vi.fn(),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "__Host-mh_session" && mocks.cookieValue !== undefined
        ? { name, value: mocks.cookieValue }
        : undefined,
    set: mocks.cookieSet,
  }),
}));
vi.mock("@/lib/security/env", () => ({ getEnv: mocks.getEnv }));
vi.mock("@/lib/auth/access", () => ({ endSession: mocks.endSession }));
vi.mock("@/lib/audit/log", () => ({ appendAuditLog: mocks.appendAuditLog }));

const { POST } = await import("@/app/api/auth/logout/route");

/** Soumission du formulaire HTML de déconnexion (pas de JavaScript). */
function logoutForm(headers: Record<string, string> = { origin: TEST_ENV.APP_ORIGIN }): Request {
  return new Request(`${TEST_ENV.APP_ORIGIN}/api/auth/logout`, {
    method: "POST",
    headers: { "content-type": "application/x-www-form-urlencoded", ...headers },
    body: "",
  });
}

function expectSessionCookieCleared() {
  expect(mocks.cookieSet).toHaveBeenCalledWith("__Host-mh_session", "", {
    httpOnly: true,
    secure: true,
    sameSite: "lax",
    path: "/",
    maxAge: 0,
  });
}

function expectRedirectToLogin(response: Response) {
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe("/connexion");
  expect(response.headers.get("cache-control")).toBe("no-store");
}

beforeEach(() => {
  mocks.cookieValue = TOKEN;
  mocks.getEnv.mockReturnValue(TEST_ENV);
  mocks.endSession.mockResolvedValue(SUBJECT);
  mocks.appendAuditLog.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("POST /api/auth/logout", () => {
  it("session valide → révoquée en base, cookie effacé, audit logout { subject }, 303 /connexion", async () => {
    const response = await POST(logoutForm());

    expectRedirectToLogin(response);
    expect(mocks.endSession).toHaveBeenCalledWith(TOKEN, expect.any(Date));
    expectSessionCookieCleared();
    expect(mocks.appendAuditLog).toHaveBeenCalledWith(
      "logout",
      { subject: SUBJECT },
      expect.any(Date),
    );
  });

  it.each([undefined, "A".repeat(43)])(
    "cookie %j sans session → cookie effacé, 303, aucun audit",
    async (cookie) => {
      mocks.cookieValue = cookie;
      mocks.endSession.mockResolvedValue(null);

      const response = await POST(logoutForm());

      expectRedirectToLogin(response);
      expectSessionCookieCleared();
      expect(mocks.appendAuditLog).not.toHaveBeenCalled();
    },
  );

  it.each<[string, Record<string, string>]>([
    ["sans Origin", {}],
    ["autre origine", { origin: "https://evil.example.invalid" }],
    ["Origin null", { origin: "null" }],
  ])("%s → 403 générique, aucune révocation, cookie conservé", async (_label, headers) => {
    const response = await POST(logoutForm(headers));

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ message: "Accès refusé." });
    expect(mocks.endSession).not.toHaveBeenCalled();
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it("révocation en échec → cookie quand même effacé, 303, console.error à texte fixe", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.endSession.mockRejectedValue(new Error("panne avec membre.test@medere.fr"));

    const response = await POST(logoutForm());

    expectRedirectToLogin(response);
    expectSessionCookieCleared();
    expect(consoleError).toHaveBeenCalledWith("Erreur de la route de déconnexion.");
    expect(consoleError.mock.calls.flat().join(" ")).not.toContain("@");
  });

  it("environnement invalide → 500 générique", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.getEnv.mockImplementation(() => {
      throw new Error("config");
    });

    const response = await POST(logoutForm());

    expect(response.status).toBe(500);
    expect(await response.json()).toEqual({ message: "Une erreur est survenue." });
  });
});
