import { DocumentReference, type Firestore, Timestamp } from "firebase-admin/firestore";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  OTP_MAX_ATTEMPTS,
  OTP_TTL_MS,
  otpCodeHash,
  type OtpDeps,
  requestOtp,
  verifyOtp,
} from "@/lib/auth/otp";
import { GUEST_SESSION_MS } from "@/lib/auth/session";
import { OtpEmailError } from "@/lib/email/send-otp";
import { COLLECTIONS } from "@/lib/firestore/collections";
import { sha256Hex } from "@/lib/security/crypto";
import { subjectKeyFor } from "@/lib/security/pii";
import { checkLimit, type LimitStore } from "@/lib/security/rate-limit";

import { createEmulatorDb } from "../../helpers/emulator-db";
import { failingLimitStore, memoryLimitStore } from "../../helpers/memory-limit-store";

// getDb() est remplacé par la base de l'émulateur : aucune lecture de .env.local.
const holder = vi.hoisted(() => ({ db: undefined as Firestore | undefined }));
const getDbMock = vi.hoisted(() =>
  vi.fn(() => {
    if (!holder.db) throw new Error("base d'émulateur non initialisée");
    return holder.db;
  }),
);
vi.mock("@/lib/firestore/admin", () => ({ getDb: getDbMock }));

// Données fictives (règle n° 8) : invité de test, adresses en example.invalid, IP de documentation.
const PEPPER = "p".repeat(32);
const GUEST = "invite.test@novetude.com";
const GUEST_KEY = subjectKeyFor(GUEST, PEPPER) as string;
const IP = "192.0.2.10";
const ADMIN_KEY = sha256Hex("sujet-test-admin");
const T0 = new Date("2026-01-05T08:00:00.000Z");
const later = (ms: number) => new Date(T0.getTime() + ms);
const SECOND = 1000;
const MINUTE = 60 * SECOND;

let close: () => Promise<void>;

function db(): Firestore {
  if (!holder.db) throw new Error("base d'émulateur non initialisée");
  return holder.db;
}

function setup(limitStore: LimitStore = memoryLimitStore()) {
  const tasks: Array<() => Promise<void>> = [];
  const sent: Array<{ to: string; code: string }> = [];
  const sendOtpEmail = vi.fn(async (to: string, code: string) => {
    sent.push({ to, code });
  });
  const deps: OtpDeps = {
    pepper: PEPPER,
    limitStore,
    sendOtpEmail,
    schedule: (task) => {
      tasks.push(task);
    },
  };
  async function runTasks() {
    while (tasks.length > 0) await tasks.shift()?.();
  }
  return { deps, tasks, sent, sendOtpEmail, runTasks, limitStore };
}

async function seedGuest(email: string, status: "active" | "revoked") {
  await db()
    .collection(COLLECTIONS.guests)
    .doc(subjectKeyFor(email, PEPPER) as string)
    .set({ email, status, addedBy: ADMIN_KEY, addedAt: T0 });
}

/** Demande un code pour l'invité actif et le renvoie (e-mail simulé). */
async function issuedCode(ctx = setup(), now = T0): Promise<string> {
  await requestOtp(GUEST, IP, now, ctx.deps);
  await ctx.runTasks();
  const code = ctx.sent.at(-1)?.code;
  if (code === undefined) throw new Error("aucun code envoyé");
  return code;
}

function wrong(code: string): string {
  return code === "000000" ? "111111" : "000000";
}

async function auditEntries() {
  return (await db().collection(COLLECTIONS.auditLog).get()).docs.map((doc) => doc.data());
}

async function auditEvents() {
  return (await auditEntries()).map((entry) => entry.event as string).sort();
}

async function otpDoc() {
  return db().collection(COLLECTIONS.otp).doc(GUEST_KEY).get();
}

async function sessionCount() {
  return (await db().collection(COLLECTIONS.sessions).get()).size;
}

beforeAll(() => {
  const emulator = createEmulatorDb();
  holder.db = emulator.db;
  close = emulator.close;
});

beforeEach(async () => {
  for (const name of [
    COLLECTIONS.guests,
    COLLECTIONS.otp,
    COLLECTIONS.sessions,
    COLLECTIONS.auditLog,
  ]) {
    await db().recursiveDelete(db().collection(name));
  }
  await seedGuest(GUEST, "active");
  getDbMock.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await close();
});

describe("otpCodeHash", () => {
  it("= HMAC(PII_PEPPER, « otp:v1:subjectKey:code »)", async () => {
    const { hmacHex } = await import("@/lib/security/crypto");
    expect(otpCodeHash(GUEST_KEY, "123456", PEPPER)).toBe(
      hmacHex(PEPPER, `otp:v1:${GUEST_KEY}:123456`),
    );
    expect(OTP_TTL_MS).toBe(10 * MINUTE);
    expect(OTP_MAX_ATTEMPTS).toBe(5);
  });
});

describe("requestOtp : réponse identique", () => {
  it.each<[string, string, boolean]>([
    ["invité actif", GUEST, true],
    ["invité révoqué", "invite.revoque@novetude.com", false],
    ["adresse inconnue du bon domaine", "inconnu.test@novetude.com", false],
    ["hors domaine", "prenom.nom@example.invalid", false],
    ["adresse invalide", "a@b@c", false],
  ])(
    "%s → accepted, une tâche planifiée, aucune lecture avant la réponse",
    async (_label, email, sends) => {
      await seedGuest("invite.revoque@novetude.com", "revoked");
      getDbMock.mockClear();
      const ctx = setup();

      const result = await requestOtp(email, IP, T0, ctx.deps);

      expect(result).toEqual({ outcome: "accepted" });
      expect(ctx.tasks).toHaveLength(1);
      expect(getDbMock).not.toHaveBeenCalled();
      expect(ctx.sendOtpEmail).not.toHaveBeenCalled();

      await ctx.runTasks();

      expect(ctx.sendOtpEmail).toHaveBeenCalledTimes(sends ? 1 : 0);
    },
  );

  it("invité actif : e-mail envoyé à l'adresse normalisée, code de 6 chiffres", async () => {
    const ctx = setup();

    await requestOtp("  Invite.Test@NOVETUDE.com ", IP, T0, ctx.deps);
    await ctx.runTasks();

    expect(ctx.sent).toHaveLength(1);
    expect(ctx.sent[0]?.to).toBe(GUEST);
    expect(ctx.sent[0]?.code).toMatch(/^\d{6}$/);
  });
});

describe("requestOtp : stockage du code", () => {
  it("otp/{subjectKey} = { codeHash, expiresAt, attempts, createdAt } ; ni code ni adresse en clair", async () => {
    const ctx = setup();
    const code = await issuedCode(ctx);

    const snapshot = await otpDoc();
    expect(snapshot.data()).toEqual({
      codeHash: otpCodeHash(GUEST_KEY, code, PEPPER),
      expiresAt: Timestamp.fromDate(later(OTP_TTL_MS)),
      attempts: 0,
      createdAt: Timestamp.fromDate(T0),
    });
    expect(snapshot.data()?.codeHash).not.toBe(code);
    expect(JSON.stringify(snapshot.data())).not.toContain("@");
  });

  it("audit : otp.requested { subject, outcome: sent } ; not_eligible sans sujet", async () => {
    const ctx = setup();
    await issuedCode(ctx);
    await requestOtp("prenom.nom@example.invalid", IP, T0, ctx.deps);
    await ctx.runTasks();

    const payloads = (await auditEntries()).map((entry) => entry.payload as unknown);
    expect(payloads).toEqual(
      expect.arrayContaining([
        { subject: GUEST_KEY, outcome: "sent" },
        { outcome: "not_eligible" },
      ]),
    );
  });

  it("un nouveau code remplace l'ancien (l'ancien est refusé, le nouveau accepté)", async () => {
    const ctx = setup();
    const first = await issuedCode(ctx);
    const second = await issuedCode(ctx, later(MINUTE));
    if (first === second) return; // tirage identique (1 chance sur 10^6) : rien à prouver

    expect(await verifyOtp(GUEST, first, IP, later(2 * MINUTE), ctx.deps)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect((await verifyOtp(GUEST, second, IP, later(2 * MINUTE), ctx.deps)).ok).toBe(true);
  });
});

describe("requestOtp : limites", () => {
  it("ordre IP → e-mail → quotidien, court-circuit : IP refusée → aucune limite par adresse consultée", async () => {
    const store = memoryLimitStore();
    for (let i = 0; i < 10; i += 1) {
      await checkLimit("otpRequestIp", IP, T0, { store, pepper: PEPPER });
    }
    const ctx = setup(store);

    const result = await requestOtp(GUEST, IP, T0, ctx.deps);

    expect(result).toEqual({ outcome: "rate_limited", retryAfterS: expect.any(Number) });
    expect([...store.counters.keys()].filter((key) => !key.startsWith("otpRequestIp:"))).toEqual(
      [],
    );
    await ctx.runTasks();
    expect(ctx.sendOtpEmail).not.toHaveBeenCalled();
  });

  it("e-mail refusée → limite quotidienne non consultée", async () => {
    const store = memoryLimitStore();
    for (let i = 0; i < 3; i += 1) {
      await checkLimit("otpRequestEmail", GUEST, T0, { store, pepper: PEPPER });
    }
    const ctx = setup(store);

    expect((await requestOtp(GUEST, IP, T0, ctx.deps)).outcome).toBe("rate_limited");
    expect(
      [...store.counters.keys()].filter((key) => key.startsWith("otpRequestEmailDaily:")),
    ).toEqual([]);
  });

  it("plafond quotidien refusé → rate_limited, aucun envoi", async () => {
    const store = memoryLimitStore();
    for (let i = 0; i < 10; i += 1) {
      await checkLimit("otpRequestEmailDaily", GUEST, T0, { store, pepper: PEPPER });
    }
    const ctx = setup(store);

    expect((await requestOtp(GUEST, IP, T0, ctx.deps)).outcome).toBe("rate_limited");
    await ctx.runTasks();
    expect(ctx.sendOtpEmail).not.toHaveBeenCalled();
  });

  it("store en panne → rate_limited ; ratelimit.degraded { limit } journalisé après la réponse", async () => {
    const ctx = setup(failingLimitStore());

    const result = await requestOtp(GUEST, IP, T0, ctx.deps);

    expect(result).toEqual({ outcome: "rate_limited", retryAfterS: 60 });
    expect(getDbMock).not.toHaveBeenCalled();
    await ctx.runTasks();
    expect((await auditEntries()).map((entry) => [entry.event, entry.payload])).toEqual([
      ["ratelimit.degraded", { limit: "otpRequestIp" }],
    ]);
  });
});

describe("requestOtp : erreurs dans after()", () => {
  it("erreur Resend → otp.request.failed { stage: send, subject, httpStatus }, rien ne remonte", async () => {
    const ctx = setup();
    ctx.sendOtpEmail.mockRejectedValueOnce(new OtpEmailError(503));

    await requestOtp(GUEST, IP, T0, ctx.deps);
    await expect(ctx.runTasks()).resolves.toBeUndefined();

    expect((await auditEntries()).map((entry) => [entry.event, entry.payload])).toEqual([
      ["otp.request.failed", { stage: "send", subject: GUEST_KEY, httpStatus: 503 }],
    ]);
  });

  it("erreur réseau Resend (sans statut) → otp.request.failed { stage: send, subject }", async () => {
    const ctx = setup();
    ctx.sendOtpEmail.mockRejectedValueOnce(new OtpEmailError());

    await requestOtp(GUEST, IP, T0, ctx.deps);
    await ctx.runTasks();

    expect((await auditEntries())[0]?.payload).toEqual({ stage: "send", subject: GUEST_KEY });
  });

  it("erreur de lecture de l'invité → otp.request.failed { stage: lookup }", async () => {
    const ctx = setup();
    const realGet = DocumentReference.prototype.get;
    vi.spyOn(DocumentReference.prototype, "get").mockImplementation(function (
      this: DocumentReference,
      ...args: Parameters<DocumentReference["get"]>
    ) {
      if (this.parent.id === COLLECTIONS.guests) return Promise.reject(new Error("panne"));
      return realGet.apply(this, args);
    });

    await requestOtp(GUEST, IP, T0, ctx.deps);
    await ctx.runTasks();

    expect((await auditEntries())[0]?.payload).toEqual({ stage: "lookup", subject: GUEST_KEY });
    expect(ctx.sendOtpEmail).not.toHaveBeenCalled();
  });

  it("erreur d'écriture du code → otp.request.failed { stage: store }, aucun envoi", async () => {
    const ctx = setup();
    vi.spyOn(DocumentReference.prototype, "set").mockRejectedValueOnce(new Error("panne"));

    await requestOtp(GUEST, IP, T0, ctx.deps);
    await ctx.runTasks();

    expect((await auditEntries())[0]?.payload).toEqual({ stage: "store", subject: GUEST_KEY });
    expect(ctx.sendOtpEmail).not.toHaveBeenCalled();
  });

  it("audit lui-même en échec → console.error (texte fixe, événement, étape), sans adresse ni code", async () => {
    const ctx = setup();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(DocumentReference.prototype, "create").mockRejectedValue(
      new Error(`panne avec ${GUEST}`),
    );

    await requestOtp(GUEST, IP, T0, ctx.deps);
    await expect(ctx.runTasks()).resolves.toBeUndefined();

    const code = ctx.sent[0]?.code ?? "";
    expect(consoleError).toHaveBeenCalledWith(
      "Échec d'écriture du journal d'audit.",
      "otp.requested",
      "sent",
    );
    for (const call of consoleError.mock.calls) {
      const printed = call.map(String).join(" ");
      expect(printed).not.toContain("@");
      expect(printed).not.toContain("invite.test");
      expect(printed).not.toContain(code);
      expect(call.every((arg) => typeof arg === "string")).toBe(true);
    }
  });
});

describe("verifyOtp", () => {
  it("bon code → session invité J+90, otp supprimé, otp.verify.success { subject }", async () => {
    const ctx = setup();
    const code = await issuedCode(ctx);

    const result = await verifyOtp(GUEST, code, IP, later(MINUTE), ctx.deps);

    expect(result).toEqual({
      ok: true,
      token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/),
      expiresAt: new Date(later(MINUTE).getTime() + GUEST_SESSION_MS),
      absoluteExpiresAt: new Date(later(MINUTE).getTime() + GUEST_SESSION_MS),
    });
    const session = await db()
      .collection(COLLECTIONS.sessions)
      .doc(sha256Hex(result.ok ? result.token : ""))
      .get();
    expect(session.data()?.subjectType).toBe("guest");
    expect(session.data()?.subjectKey).toBe(GUEST_KEY);
    expect((await otpDoc()).exists).toBe(false);
    expect(await auditEvents()).toEqual(["otp.requested", "otp.verify.success"]);
  });

  it("code valide à 9 min 59 s", async () => {
    const ctx = setup();
    const code = await issuedCode(ctx);

    expect((await verifyOtp(GUEST, code, IP, later(OTP_TTL_MS - SECOND), ctx.deps)).ok).toBe(true);
  });

  it("code expiré à 10 min → refusé, supprimé, otp.verify.failed { reason: expired }", async () => {
    const ctx = setup();
    const code = await issuedCode(ctx);

    expect(await verifyOtp(GUEST, code, IP, later(OTP_TTL_MS), ctx.deps)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect((await otpDoc()).exists).toBe(false);
    expect((await auditEntries()).map((entry) => entry.payload)).toContainEqual({
      subject: GUEST_KEY,
      reason: "expired",
    });
  });

  it("code réutilisé → refusé (no_code)", async () => {
    const ctx = setup();
    const code = await issuedCode(ctx);
    await verifyOtp(GUEST, code, IP, later(MINUTE), ctx.deps);

    expect(await verifyOtp(GUEST, code, IP, later(2 * MINUTE), ctx.deps)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect(await sessionCount()).toBe(1);
  });

  it("4 mauvais codes puis le bon → accepté (attempts compté)", async () => {
    const ctx = setup();
    const code = await issuedCode(ctx);
    for (let i = 1; i <= 4; i += 1) {
      expect((await verifyOtp(GUEST, wrong(code), IP, later(MINUTE), ctx.deps)).ok).toBe(false);
      expect((await otpDoc()).data()?.attempts).toBe(i);
    }

    expect((await verifyOtp(GUEST, code, IP, later(MINUTE), ctx.deps)).ok).toBe(true);
  });

  it("5 mauvais codes → verrouillé : otp supprimé, otp.locked, le bon code ensuite refusé", async () => {
    const ctx = setup();
    const code = await issuedCode(ctx);
    for (let i = 0; i < 5; i += 1) {
      await verifyOtp(GUEST, wrong(code), IP, later(MINUTE), ctx.deps);
    }

    expect((await otpDoc()).exists).toBe(false);
    expect(await auditEvents()).toContain("otp.locked");
    expect((await verifyOtp(GUEST, code, IP, later(MINUTE), ctx.deps)).ok).toBe(false);
    expect(await sessionCount()).toBe(0);
  });

  it("invité révoqué entre la demande et la vérification → refusé, code supprimé, aucune session", async () => {
    const ctx = setup();
    const code = await issuedCode(ctx);
    await db().collection(COLLECTIONS.guests).doc(GUEST_KEY).update({ status: "revoked" });

    expect(await verifyOtp(GUEST, code, IP, later(MINUTE), ctx.deps)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect((await otpDoc()).exists).toBe(false);
    expect(await sessionCount()).toBe(0);
    expect((await auditEntries()).map((entry) => entry.payload)).toContainEqual({
      subject: GUEST_KEY,
      reason: "inactive",
    });
  });

  it("document otp mal formé → refusé et supprimé", async () => {
    await db().collection(COLLECTIONS.otp).doc(GUEST_KEY).set({ codeHash: 42 });
    const ctx = setup();

    expect((await verifyOtp(GUEST, "123456", IP, T0, ctx.deps)).ok).toBe(false);
    expect((await otpDoc()).exists).toBe(false);
  });

  it.each<[string, string, string, string]>([
    ["code mal formé", GUEST, "12a456", "malformed"],
    ["adresse invalide", "a@b@c", "123456", "malformed"],
    ["hors domaine", "prenom.nom@example.invalid", "123456", "not_eligible"],
  ])("%s → refusé sans lecture du code", async (_label, email, code, reason) => {
    const ctx = setup();

    expect(await verifyOtp(email, code, IP, T0, ctx.deps)).toEqual({
      ok: false,
      reason: "invalid",
    });
    expect((await auditEntries()).map((entry) => entry.payload)).toEqual([{ reason }]);
  });

  it("limites : IP refusée → rate_limited, limite par adresse non consultée, aucune lecture Firestore", async () => {
    const store = memoryLimitStore();
    for (let i = 0; i < 20; i += 1) {
      await checkLimit("otpVerifyIp", IP, T0, { store, pepper: PEPPER });
    }
    getDbMock.mockClear();

    const result = await verifyOtp(GUEST, "123456", IP, T0, setup(store).deps);

    expect(result).toEqual({ ok: false, reason: "rate_limited", retryAfterS: expect.any(Number) });
    expect(getDbMock).not.toHaveBeenCalled();
    expect(
      [...store.counters.keys()].filter((key) => key.startsWith("otpVerifyEmailDaily:")),
    ).toEqual([]);
  });

  it("limites : plafond quotidien de l'adresse refusé → rate_limited, aucune lecture Firestore", async () => {
    const store = memoryLimitStore();
    for (let i = 0; i < 10; i += 1) {
      await checkLimit("otpVerifyEmailDaily", GUEST, T0, { store, pepper: PEPPER });
    }
    getDbMock.mockClear();

    const result = await verifyOtp(GUEST, "123456", IP, T0, setup(store).deps);

    expect(result.ok).toBe(false);
    expect(getDbMock).not.toHaveBeenCalled();
  });

  it("store en panne → rate_limited et ratelimit.degraded journalisé", async () => {
    const result = await verifyOtp(GUEST, "123456", IP, T0, setup(failingLimitStore()).deps);

    expect(result).toEqual({ ok: false, reason: "rate_limited", retryAfterS: 60 });
    expect((await auditEntries()).map((entry) => [entry.event, entry.payload])).toEqual([
      ["ratelimit.degraded", { limit: "otpVerifyIp" }],
    ]);
  });

  it("createSession en échec après un bon code → session_error, code consommé, otp.verify.failed { reason: session_error }", async () => {
    const ctx = setup();
    const code = await issuedCode(ctx);
    const realCreate = DocumentReference.prototype.create;
    vi.spyOn(DocumentReference.prototype, "create").mockImplementation(function (
      this: DocumentReference,
      ...args: Parameters<DocumentReference["create"]>
    ) {
      if (this.parent.id === COLLECTIONS.sessions) return Promise.reject(new Error("panne"));
      return realCreate.apply(this, args);
    });

    expect(await verifyOtp(GUEST, code, IP, later(MINUTE), ctx.deps)).toEqual({
      ok: false,
      reason: "session_error",
    });
    expect((await otpDoc()).exists).toBe(false);
    expect((await auditEntries()).map((entry) => entry.payload)).toContainEqual({
      subject: GUEST_KEY,
      reason: "session_error",
    });
  });

  it("audit en échec pendant la vérification → connexion quand même (meilleur effort) et console.error", async () => {
    const ctx = setup();
    const code = await issuedCode(ctx);
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const realCreate = DocumentReference.prototype.create;
    vi.spyOn(DocumentReference.prototype, "create").mockImplementation(function (
      this: DocumentReference,
      ...args: Parameters<DocumentReference["create"]>
    ) {
      if (this.parent.id === COLLECTIONS.auditLog) return Promise.reject(new Error("panne"));
      return realCreate.apply(this, args);
    });

    expect((await verifyOtp(GUEST, code, IP, later(MINUTE), ctx.deps)).ok).toBe(true);
    expect(consoleError).toHaveBeenCalledWith(
      "Échec d'écriture du journal d'audit.",
      "otp.verify.success",
      "verify",
    );
  });

  it("deux verifyOtp simultanés avec le bon code → un seul succès, une seule session", async () => {
    const ctx = setup();
    const code = await issuedCode(ctx);

    const results = await Promise.all([
      verifyOtp(GUEST, code, IP, later(MINUTE), ctx.deps),
      verifyOtp(GUEST, code, IP, later(MINUTE), ctx.deps),
    ]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(await sessionCount()).toBe(1);
  });
});

describe("journal d'audit sans PII", () => {
  it("parcours complet : aucun document du journal ne contient d'adresse, de @ ni de code", async () => {
    const ctx = setup();
    const code = await issuedCode(ctx);
    await verifyOtp(GUEST, wrong(code), IP, later(MINUTE), ctx.deps);
    await verifyOtp(GUEST, code, IP, later(MINUTE), ctx.deps);
    await requestOtp("prenom.nom@example.invalid", IP, later(MINUTE), ctx.deps);
    await ctx.runTasks();

    const entries = await auditEntries();
    const raw = JSON.stringify(entries);
    expect(raw).not.toContain("@");
    expect(raw).not.toContain("invite.test");
    expect(raw).not.toContain("example.invalid");
    // Le code (6 chiffres) peut apparaître par hasard dans une empreinte hexadécimale :
    // on vérifie donc chaque valeur qui n'est pas une empreinte.
    const values = entries.flatMap((entry) => Object.values(entry.payload as object));
    for (const value of values) {
      if (typeof value === "string" && /^[0-9a-f]{64}$/.test(value)) continue;
      expect(String(value)).not.toContain(code);
    }
  });
});
