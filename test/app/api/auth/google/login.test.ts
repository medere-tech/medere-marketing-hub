import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { SESSION_COOKIE, sessionCookieAttributes } from "@/lib/auth/cookie";
import { checkLimit } from "@/lib/security/rate-limit";

import { failingLimitStore, memoryLimitStore } from "../../../../helpers/memory-limit-store";
import { postJson, TEST_ENV } from "../otp/route-helpers";

const ENV = { ...TEST_ENV, GOOGLE_CLIENT_ID: "1234567890-abc123def456.apps.googleusercontent.com" };
const NONCE = "N".repeat(43);
const SUBJECT = "a".repeat(64);
const TOKEN = "S".repeat(43);

const mocks = vi.hoisted(() => ({
  cookieGet: vi.fn(),
  cookieSet: vi.fn(),
  getEnv: vi.fn(),
  createUpstashStore: vi.fn(),
  verifyTeamLogin: vi.fn(),
  verifier: vi.fn(),
  createGoogleIdTokenVerifier: vi.fn(),
  createSession: vi.fn(),
  appendAuditLog: vi.fn(),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({ get: mocks.cookieGet, set: mocks.cookieSet }),
}));
vi.mock("@/lib/security/env", () => ({ getEnv: mocks.getEnv }));
vi.mock("@/lib/security/rate-limit-upstash", () => ({
  createUpstashStore: mocks.createUpstashStore,
}));
vi.mock("@/lib/auth/google", () => ({ verifyTeamLogin: mocks.verifyTeamLogin }));
vi.mock("@/lib/auth/google-token", () => ({
  createGoogleIdTokenVerifier: mocks.createGoogleIdTokenVerifier,
}));
vi.mock("@/lib/auth/session", () => ({ createSession: mocks.createSession }));
vi.mock("@/lib/audit/log", () => ({ appendAuditLog: mocks.appendAuditLog }));

const ipMocks = vi.hoisted(() => ({
  clientIpFor: vi.fn(async () => "192.0.2.10"),
}));
vi.mock("@/lib/security/client-ip-signal", () => ({ clientIpFor: ipMocks.clientIpFor }));

const { POST, maxDuration } = await import("@/app/api/auth/google/route");

const PATH = "/api/auth/google";
const BODY_GOOGLE_LOGIN = { credential: "jeton-google" };
const REFUSED = { message: "Accès refusé." };

async function expectJson(response: Response, status: number, body: unknown) {
  expect(response.status).toBe(status);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(await response.json()).toEqual(body);
}

function expectNonceDeleted() {
  expect(mocks.cookieSet).toHaveBeenCalledWith("__Host-mh_gnonce", "", {
    httpOnly: true,
    secure: true,
    sameSite: "strict",
    path: "/",
    maxAge: 0,
  });
}

function auditCalls() {
  return mocks.appendAuditLog.mock.calls.map(([event, payload]) => [event, payload]);
}

let store: ReturnType<typeof memoryLimitStore>;

beforeEach(() => {
  store = memoryLimitStore();
  mocks.getEnv.mockReturnValue(ENV);
  mocks.createUpstashStore.mockReturnValue(store);
  mocks.createGoogleIdTokenVerifier.mockReturnValue(mocks.verifier);
  mocks.cookieGet.mockImplementation((name: string) =>
    name === "__Host-mh_gnonce" ? { name, value: NONCE } : undefined,
  );
  mocks.verifyTeamLogin.mockResolvedValue({ ok: true, subjectKey: SUBJECT });
  mocks.createSession.mockResolvedValue({
    token: TOKEN,
    expiresAt: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
    absoluteExpiresAt: new Date(Date.now() + 90 * 24 * 60 * 60 * 1000),
  });
  mocks.appendAuditLog.mockResolvedValue(undefined);
});

afterEach(() => {
  vi.clearAllMocks();
  vi.restoreAllMocks();
});

describe("POST /api/auth/google : succès", () => {
  it("membre → 200, session équipe, cookie de session, nonce supprimé, audit success", async () => {
    const response = await POST(postJson(PATH, { credential: "jeton-google" }));

    await expectJson(response, 200, { message: "Connexion réussie." });
    expect(mocks.createGoogleIdTokenVerifier).toHaveBeenCalledWith(ENV.GOOGLE_CLIENT_ID);
    expect(mocks.verifyTeamLogin).toHaveBeenCalledWith("jeton-google", NONCE, {
      verifyIdToken: mocks.verifier,
      pepper: ENV.PII_PEPPER,
      now: expect.any(Date),
    });
    const [subject, now] = mocks.createSession.mock.calls[0] ?? [];
    expect(subject).toEqual({ subjectType: "member", subjectKey: SUBJECT });
    // Max-Age du cookie = échéance ABSOLUE (création + 90 j), jamais l’échéance glissante.
    const { token, absoluteExpiresAt } = (await mocks.createSession.mock.results[0]?.value) as {
      token: string;
      absoluteExpiresAt: Date;
    };
    expect(mocks.cookieSet).toHaveBeenCalledWith(
      SESSION_COOKIE,
      token,
      sessionCookieAttributes(absoluteExpiresAt, now as Date),
    );
    expectNonceDeleted();
    expect(auditCalls()).toEqual([["login.google.success", { subject: SUBJECT }]]);
  });
});

describe("POST /api/auth/google : refus identiques", () => {
  it.each<[string, Record<string, unknown>, Record<string, unknown>]>([
    ["invalid_token", { ok: false, reason: "invalid_token" }, { reason: "invalid_token" }],
    ["nonce", { ok: false, reason: "nonce" }, { reason: "nonce" }],
    ["unverified", { ok: false, reason: "unverified" }, { reason: "unverified" }],
    ["domain", { ok: false, reason: "domain" }, { reason: "domain" }],
    [
      "not_member",
      { ok: false, reason: "not_member", subjectKey: SUBJECT },
      { reason: "not_member", subject: SUBJECT },
    ],
    [
      "inactive",
      { ok: false, reason: "inactive", subjectKey: SUBJECT },
      { reason: "inactive", subject: SUBJECT },
    ],
  ])(
    "%s → 403 identique, aucune session, nonce supprimé, audit",
    async (_label, result, payload) => {
      mocks.verifyTeamLogin.mockResolvedValue(result);

      const response = await POST(postJson(PATH, { credential: "jeton-google" }));

      await expectJson(response, 403, REFUSED);
      expect(mocks.createSession).not.toHaveBeenCalled();
      expect(mocks.cookieSet).not.toHaveBeenCalledWith(
        SESSION_COOKIE,
        expect.anything(),
        expect.anything(),
      );
      expectNonceDeleted();
      expect(auditCalls()).toEqual([["login.google.refused", payload]]);
    },
  );

  it("cookie de nonce absent → le nonce attendu transmis est undefined", async () => {
    mocks.cookieGet.mockReturnValue(undefined);
    mocks.verifyTeamLogin.mockResolvedValue({ ok: false, reason: "nonce" });

    await expectJson(await POST(postJson(PATH, { credential: "x" })), 403, REFUSED);
    expect(mocks.verifyTeamLogin.mock.calls[0]?.[1]).toBeUndefined();
  });
});

describe("POST /api/auth/google : limite avant le jeton", () => {
  it("limite IP atteinte → 429 + Retry-After, vérificateur jamais appelé", async () => {
    const now = new Date();
    for (let i = 0; i < 30; i += 1) {
      await checkLimit("googleLoginIp", "192.0.2.10", now, { store, pepper: ENV.PII_PEPPER });
    }

    const response = await POST(postJson(PATH, { credential: "jeton-google" }));

    expect(Number(response.headers.get("retry-after"))).toBeGreaterThan(0);
    await expectJson(response, 429, { message: "Trop de tentatives. Réessayez plus tard." });
    expect(mocks.verifyTeamLogin).not.toHaveBeenCalled();
    expect(mocks.verifier).not.toHaveBeenCalled();
  });

  it("chaque tentative consomme la limite, même avec un jeton refusé", async () => {
    mocks.verifyTeamLogin.mockResolvedValue({ ok: false, reason: "invalid_token" });

    await POST(postJson(PATH, { credential: "faux" }));

    expect([...store.counters.keys()].some((key) => key.startsWith("googleLoginIp:"))).toBe(true);
  });

  it("store en panne → connexion possible (passage) et ratelimit.degraded journalisé", async () => {
    mocks.createUpstashStore.mockReturnValue(failingLimitStore());

    const response = await POST(postJson(PATH, { credential: "jeton-google" }));

    expect(response.status).toBe(200);
    expect(auditCalls()).toContainEqual(["ratelimit.degraded", { limit: "googleLoginIp" }]);
  });
});

describe("POST /api/auth/google : contrôles de la requête", () => {
  it("autre origine → 403, rien d'autre", async () => {
    const response = await POST(
      postJson(PATH, { credential: "x" }, { origin: "https://evil.example.invalid" }),
    );

    await expectJson(response, 403, REFUSED);
    expect(store.incr).not.toHaveBeenCalled();
    expect(mocks.verifyTeamLogin).not.toHaveBeenCalled();
  });

  it("Content-Type autre que JSON → 415", async () => {
    const response = await POST(
      postJson(PATH, { credential: "x" }, { "content-type": "text/plain" }),
    );

    await expectJson(response, 415, { message: "Type de contenu non pris en charge." });
  });

  it("corps de 3 Ko accepté (limite de 4 Ko pour cette route)", async () => {
    const response = await POST(postJson(PATH, { credential: "x".repeat(3000) }));

    expect(response.status).toBe(200);
  });

  it("Content-Length > 4 Ko → 413", async () => {
    const response = await POST(postJson(PATH, { credential: "x" }, { "content-length": "4097" }));

    await expectJson(response, 413, { message: "Requête trop volumineuse." });
  });

  it.each<[string, unknown]>([
    ["clé en plus", { credential: "x", role: "admin" }],
    ["credential vide", { credential: "" }],
    ["credential non chaîne", { credential: 42 }],
    ["credential absent", {}],
    ["ancien champ idToken", { idToken: "x" }],
  ])("%s → 400, limite non consommée", async (_label, body) => {
    await expectJson(await POST(postJson(PATH, body)), 400, { message: "Requête invalide." });
    expect(store.incr).not.toHaveBeenCalled();
  });
});

describe("POST /api/auth/google : Google indisponible", () => {
  it("maxDuration = 30 s (limites 2 × 2 s, certificats 8 s, Firestore, marge)", () => {
    expect(maxDuration).toBe(30);
  });

  it("google_unavailable → 503 générique, audit refused { reason }, aucune session, nonce supprimé", async () => {
    mocks.verifyTeamLogin.mockResolvedValue({ ok: false, reason: "google_unavailable" });

    const response = await POST(postJson(PATH, { credential: "jeton-google" }));

    await expectJson(response, 503, { message: "Service momentanément indisponible." });
    expect(mocks.createSession).not.toHaveBeenCalled();
    expectNonceDeleted();
    expect(auditCalls()).toEqual([["login.google.refused", { reason: "google_unavailable" }]]);
  });

  it("erreur Firestore pendant verifyTeamLogin (consommation du nonce) → 500 générique", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.verifyTeamLogin.mockRejectedValue(new Error("panne"));

    await expectJson(await POST(postJson(PATH, { credential: "jeton-google" })), 500, {
      message: "Une erreur est survenue.",
    });
  });
});

describe("POST /api/auth/google : erreurs", () => {
  it("createSession en échec → 500 générique, console.error à texte fixe", async () => {
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.createSession.mockRejectedValue(new Error("panne avec membre.test@medere.fr"));

    const response = await POST(postJson(PATH, { credential: "jeton-google" }));

    await expectJson(response, 500, { message: "Une erreur est survenue." });
    expect(consoleError).toHaveBeenCalledWith("Erreur de la route de connexion Google.");
    for (const call of consoleError.mock.calls) {
      expect(call.join(" ")).not.toContain("@");
    }
  });

  it("environnement invalide → 500 générique", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.getEnv.mockImplementation(() => {
      throw new Error("config");
    });

    await expectJson(await POST(postJson(PATH, { credential: "x" })), 500, {
      message: "Une erreur est survenue.",
    });
  });

  it("audit en échec → connexion quand même (meilleur effort)", async () => {
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    mocks.appendAuditLog.mockRejectedValue(new Error("panne"));

    expect((await POST(postJson(PATH, { credential: "jeton-google" }))).status).toBe(200);
  });
});

describe("IP du client (google.login)", () => {
  it("passe par clientIpFor avec le nom de la route (signalement « unknown » sur Vercel)", async () => {
    const route = await import("@/lib/security/client-ip-signal");
    expect(route.clientIpFor).toBe(ipMocks.clientIpFor);
    ipMocks.clientIpFor.mockClear();
    // Chemin nominal explicite : le test ne doit pas passer en traversant la branche 500.
    mocks.verifyTeamLogin.mockResolvedValue({ ok: true, subjectKey: SUBJECT });

    const response = await POST(postJson(PATH, BODY_GOOGLE_LOGIN));

    expect(response.status).toBe(200);
    expect(ipMocks.clientIpFor).toHaveBeenCalledWith(
      expect.any(Headers),
      "google.login",
      expect.any(Date),
    );
  });
});
