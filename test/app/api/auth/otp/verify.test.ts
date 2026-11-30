import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SESSION_COOKIE, sessionCookieAttributes } from "@/lib/auth/cookie";

import { postJson, TEST_ENV } from "./route-helpers";

const mocks = vi.hoisted(() => ({
  cookieSet: vi.fn(),
  getEnv: vi.fn(),
  createUpstashStore: vi.fn(),
  verifyOtp: vi.fn(),
}));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: mocks.cookieSet }) }));
vi.mock("@/lib/security/env", () => ({ getEnv: mocks.getEnv }));
vi.mock("@/lib/security/rate-limit-upstash", () => ({
  createUpstashStore: mocks.createUpstashStore,
}));
vi.mock("@/lib/auth/otp", () => ({ verifyOtp: mocks.verifyOtp }));

const ipMocks = vi.hoisted(() => ({
  clientIpFor: vi.fn(async () => "192.0.2.10"),
}));
vi.mock("@/lib/security/client-ip-signal", () => ({ clientIpFor: ipMocks.clientIpFor }));

const { POST } = await import("@/app/api/auth/otp/verify/route");

const PATH = "/api/auth/otp/verify";
const BODY_OTP_VERIFY = { email: "invite.test@novetude.com", code: "123456" };
const EMAIL = "invite.test@novetude.com";
const STORE = { kind: "store-fictif" };
const TOKEN = "A".repeat(43);
const ERROR_MESSAGE = { message: "Une erreur est survenue. Demandez un nouveau code." };

async function expectJson(response: Response, status: number, body: unknown) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual(body);
}

beforeEach(() => {
  mocks.getEnv.mockReturnValue(TEST_ENV);
  mocks.createUpstashStore.mockReturnValue(STORE);
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("POST /api/auth/otp/verify", () => {
  it("succès → 200, cookie de session posé avec les attributs de T6, no-store", async () => {
    const expiresAt = new Date(Date.now() + 89 * 24 * 60 * 60 * 1000);
    const absoluteExpiresAt = new Date(Date.now() + 90 * 24 * 60 * 60 * 1000);
    mocks.verifyOtp.mockResolvedValue({ ok: true, token: TOKEN, expiresAt, absoluteExpiresAt });

    const response = await POST(postJson(PATH, { email: EMAIL, code: "123456" }));

    await expectJson(response, 200, { message: "Connexion réussie." });
    const [email, code, ip, now, deps] = mocks.verifyOtp.mock.calls[0] ?? [];
    expect([email, code, ip]).toEqual([EMAIL, "123456", "192.0.2.10"]);
    expect(deps).toEqual({ pepper: TEST_ENV.PII_PEPPER, limitStore: STORE });
    expect(mocks.createUpstashStore).toHaveBeenCalledWith({
      url: TEST_ENV.UPSTASH_REDIS_REST_URL,
      token: TEST_ENV.UPSTASH_REDIS_REST_TOKEN,
    });
    expect(mocks.cookieSet).toHaveBeenCalledWith(
      SESSION_COOKIE,
      TOKEN,
      sessionCookieAttributes(absoluteExpiresAt, now as Date),
    );
  });

  it("code invalide → 401 générique, aucun cookie", async () => {
    mocks.verifyOtp.mockResolvedValue({ ok: false, reason: "invalid" });

    const response = await POST(postJson(PATH, { email: EMAIL, code: "123456" }));

    await expectJson(response, 401, { message: "Code invalide ou expiré." });
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it("rate_limited → 429, Retry-After", async () => {
    mocks.verifyOtp.mockResolvedValue({ ok: false, reason: "rate_limited", retryAfterS: 60 });

    const response = await POST(postJson(PATH, { email: EMAIL, code: "123456" }));

    expect(response.headers.get("retry-after")).toBe("60");
    await expectJson(response, 429, { message: "Trop de tentatives. Réessayez plus tard." });
  });

  it("session_error → 500 « Une erreur est survenue. Demandez un nouveau code. »", async () => {
    mocks.verifyOtp.mockResolvedValue({ ok: false, reason: "session_error" });

    const response = await POST(postJson(PATH, { email: EMAIL, code: "123456" }));

    await expectJson(response, 500, ERROR_MESSAGE);
    expect(mocks.cookieSet).not.toHaveBeenCalled();
  });

  it("erreur inattendue → 500 générique, console.error à texte fixe", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.verifyOtp.mockRejectedValue(new Error(`panne pour ${EMAIL}`));

    const response = await POST(postJson(PATH, { email: EMAIL, code: "123456" }));

    await expectJson(response, 500, ERROR_MESSAGE);
    expect(consoleError).toHaveBeenCalledWith("Erreur de la route de vérification de code.");
  });

  it("Origin absent → 403", async () => {
    const request = new Request(`${TEST_ENV.APP_ORIGIN}${PATH}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ email: EMAIL, code: "123456" }),
    });

    await expectJson(await POST(request), 403, { message: "Accès refusé." });
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
  });

  it("Content-Type absent de JSON → 415", async () => {
    const response = await POST(
      postJson(PATH, { email: EMAIL, code: "123456" }, { "content-type": "text/plain" }),
    );

    await expectJson(response, 415, { message: "Type de contenu non pris en charge." });
  });

  it("Content-Length > 2 Ko → 413", async () => {
    const response = await POST(
      postJson(PATH, { email: EMAIL, code: "123456" }, { "content-length": "5000" }),
    );

    await expectJson(response, 413, { message: "Requête trop volumineuse." });
  });

  it.each([
    ["code à 5 chiffres", { email: EMAIL, code: "12345" }],
    ["code non numérique", { email: EMAIL, code: "12a456" }],
    ["code numérique (nombre)", { email: EMAIL, code: 123456 }],
    ["clé en plus", { email: EMAIL, code: "123456", token: "x" }],
    ["email > 254", { email: `${"x".repeat(250)}@novetude.com`, code: "123456" }],
    ["code absent", { email: EMAIL }],
  ])("%s → 400", async (_label, body) => {
    await expectJson(await POST(postJson(PATH, body)), 400, { message: "Requête invalide." });
    expect(mocks.verifyOtp).not.toHaveBeenCalled();
  });
});

describe("IP du client (otp.verify)", () => {
  it("passe par clientIpFor avec le nom de la route (signalement « unknown » sur Vercel)", async () => {
    const route = await import("@/lib/security/client-ip-signal");
    expect(route.clientIpFor).toBe(ipMocks.clientIpFor);
    ipMocks.clientIpFor.mockClear();
    // Chemin nominal explicite : le test ne doit pas passer en traversant la branche 500.
    mocks.verifyOtp.mockResolvedValue({
      ok: true,
      token: TOKEN,
      expiresAt: new Date(Date.now() + 60_000),
      absoluteExpiresAt: new Date(Date.now() + 60_000),
    });

    const response = await POST(postJson(PATH, BODY_OTP_VERIFY));

    expect(response.status).toBe(200);
    expect(ipMocks.clientIpFor).toHaveBeenCalledWith(
      expect.any(Headers),
      "otp.verify",
      expect.any(Date),
    );
  });
});
