import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { postJson, TEST_ENV } from "./route-helpers";

const mocks = vi.hoisted(() => ({
  after: vi.fn(),
  getEnv: vi.fn(),
  createUpstashStore: vi.fn(),
  requestOtp: vi.fn(),
  sendOtpEmail: vi.fn(),
}));
vi.mock("next/server", () => ({ after: mocks.after }));
vi.mock("@/lib/security/env", () => ({ getEnv: mocks.getEnv }));
vi.mock("@/lib/security/rate-limit-upstash", () => ({
  createUpstashStore: mocks.createUpstashStore,
}));
vi.mock("@/lib/auth/otp", () => ({ requestOtp: mocks.requestOtp }));
vi.mock("@/lib/email/send-otp", () => ({ sendOtpEmail: mocks.sendOtpEmail }));

const ipMocks = vi.hoisted(() => ({
  clientIpFor: vi.fn(async () => "192.0.2.10"),
}));
vi.mock("@/lib/security/client-ip-signal", () => ({ clientIpFor: ipMocks.clientIpFor }));

const { POST, maxDuration } = await import("@/app/api/auth/otp/request/route");

const PATH = "/api/auth/otp/request";
const BODY_OTP_REQUEST = { email: "invite.test@novetude.com" };
const EMAIL = "invite.test@novetude.com";
const STORE = { kind: "store-fictif" };
const ACCEPTED = { message: "Si cette adresse est autorisée, un code vient d'être envoyé." };

async function expectJson(response: Response, status: number, body: unknown) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual(body);
}

beforeEach(() => {
  mocks.getEnv.mockReturnValue(TEST_ENV);
  mocks.createUpstashStore.mockReturnValue(STORE);
  mocks.requestOtp.mockResolvedValue({ outcome: "accepted" });
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("POST /api/auth/otp/request", () => {
  it("maxDuration = 30 s", () => {
    expect(maxDuration).toBe(30);
  });

  it("accepted → 200, message unique, no-store ; dépendances câblées", async () => {
    const response = await POST(postJson(PATH, { email: EMAIL }));

    await expectJson(response, 200, ACCEPTED);
    expect(mocks.createUpstashStore).toHaveBeenCalledWith({
      url: TEST_ENV.UPSTASH_REDIS_REST_URL,
      token: TEST_ENV.UPSTASH_REDIS_REST_TOKEN,
    });
    const [email, ip, now, deps] = mocks.requestOtp.mock.calls[0] ?? [];
    expect(email).toBe(EMAIL);
    expect(ip).toBe("192.0.2.10");
    expect(now).toBeInstanceOf(Date);
    expect(deps.pepper).toBe(TEST_ENV.PII_PEPPER);
    expect(deps.limitStore).toBe(STORE);

    const task = async () => undefined;
    deps.schedule(task);
    expect(mocks.after).toHaveBeenCalledWith(task);

    await deps.sendOtpEmail(EMAIL, "123456");
    expect(mocks.sendOtpEmail).toHaveBeenCalledWith(EMAIL, "123456", {
      apiKey: TEST_ENV.RESEND_API_KEY,
      from: TEST_ENV.RESEND_FROM,
    });
  });

  it("même corps et même statut quelle que soit l'adresse (la route ne distingue rien)", async () => {
    const bodies = [];
    for (const email of [
      EMAIL,
      "inconnu.test@novetude.com",
      "prenom.nom@example.invalid",
      "a@b@c",
    ]) {
      const response = await POST(postJson(PATH, { email }));
      bodies.push([response.status, await response.text()]);
    }

    expect(new Set(bodies.map((entry) => JSON.stringify(entry))).size).toBe(1);
  });

  it("rate_limited → 429, Retry-After, no-store", async () => {
    mocks.requestOtp.mockResolvedValue({ outcome: "rate_limited", retryAfterS: 840 });

    const response = await POST(postJson(PATH, { email: EMAIL }));

    expect(response.headers.get("retry-after")).toBe("840");
    await expectJson(response, 429, { message: "Trop de demandes. Réessayez plus tard." });
  });

  it("autre origine → 403, aucun appel", async () => {
    const response = await POST(
      postJson(PATH, { email: EMAIL }, { origin: "https://evil.example.invalid" }),
    );

    await expectJson(response, 403, { message: "Accès refusé." });
    expect(mocks.requestOtp).not.toHaveBeenCalled();
  });

  it("Content-Type autre que JSON → 415", async () => {
    const response = await POST(postJson(PATH, { email: EMAIL }, { "content-type": "text/plain" }));

    await expectJson(response, 415, { message: "Type de contenu non pris en charge." });
    expect(mocks.requestOtp).not.toHaveBeenCalled();
  });

  it("corps > 2 Ko → 413", async () => {
    const response = await POST(postJson(PATH, { email: "x".repeat(3000) }));

    await expectJson(response, 413, { message: "Requête trop volumineuse." });
  });

  it.each([
    ["clé en plus", { email: EMAIL, role: "admin" }],
    ["email > 254 caractères", { email: `${"x".repeat(245)}@novetude.com` }],
    ["email non chaîne", { email: 42 }],
  ])("%s → 400", async (_label, body) => {
    const response = await POST(postJson(PATH, body));

    await expectJson(response, 400, { message: "Requête invalide." });
    expect(mocks.requestOtp).not.toHaveBeenCalled();
  });

  it("erreur inattendue (configuration) → 500 générique, console.error à texte fixe", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.getEnv.mockImplementation(() => {
      throw new Error("secret-fictif");
    });

    const response = await POST(postJson(PATH, { email: EMAIL }));

    await expectJson(response, 500, { message: "Une erreur est survenue." });
    expect(consoleError).toHaveBeenCalledWith("Erreur de la route de demande de code.");
  });

  it("requestOtp en erreur → 500 générique", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.requestOtp.mockRejectedValue(new Error(`panne pour ${EMAIL}`));

    const response = await POST(postJson(PATH, { email: EMAIL }));

    await expectJson(response, 500, { message: "Une erreur est survenue." });
  });
});

describe("IP du client (otp.request)", () => {
  it("passe par clientIpFor avec le nom de la route (signalement « unknown » sur Vercel)", async () => {
    const route = await import("@/lib/security/client-ip-signal");
    expect(route.clientIpFor).toBe(ipMocks.clientIpFor);
    ipMocks.clientIpFor.mockClear();
    // Chemin nominal explicite : le test ne doit pas passer en traversant la branche 500.
    mocks.requestOtp.mockResolvedValue({ outcome: "accepted" });

    const response = await POST(postJson(PATH, BODY_OTP_REQUEST));

    expect(response.status).toBe(200);
    expect(ipMocks.clientIpFor).toHaveBeenCalledWith(
      expect.any(Headers),
      "otp.request",
      expect.any(Date),
    );
  });
});
