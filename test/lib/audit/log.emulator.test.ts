import { DocumentReference, type Firestore, Timestamp } from "firebase-admin/firestore";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  AUDIT_EVENTS,
  type AuditEvent,
  type AuditPayload,
  AuditPiiError,
  type AuditPiiReason,
  appendAuditLog,
} from "@/lib/audit/log";
import { COLLECTIONS } from "@/lib/firestore/collections";
import { sha256Hex } from "@/lib/security/crypto";

import { createEmulatorDb } from "../../helpers/emulator-db";

// getDb() est remplacé par la base de l'émulateur : aucune lecture de .env.local,
// aucun identifiant, aucun accès possible au vrai projet.
const holder = vi.hoisted(() => ({ db: undefined as Firestore | undefined }));
vi.mock("@/lib/firestore/admin", () => ({
  getDb: () => {
    if (!holder.db) throw new Error("base d'émulateur non initialisée");
    return holder.db;
  },
}));

const T0 = new Date("2026-01-05T08:00:00.000Z");
// Empreintes fictives : libellés de test, aucune donnée réelle.
const ACTOR = sha256Hex("sujet-test-audit");
const IP_HASH = sha256Hex("ip-test-audit");
// Empreinte au bon format contenant volontairement 10 chiffres consécutifs.
const DIGEST_WITH_DIGITS = "0123456789" + "a".repeat(54);

let close: () => Promise<void>;

function auditCollection() {
  if (!holder.db) throw new Error("base d'émulateur non initialisée");
  return holder.db.collection(COLLECTIONS.auditLog);
}

async function storedCount() {
  return (await auditCollection().get()).size;
}

/** Payload volontairement hors type, pour tester la garde à l'exécution. */
function untyped(payload: unknown): AuditPayload {
  return payload as AuditPayload;
}

async function expectRefused(payload: unknown, reason: AuditPiiReason) {
  const error: unknown = await appendAuditLog("logout", untyped(payload), T0).catch(
    (caught: unknown) => caught,
  );
  expect(error).toBeInstanceOf(AuditPiiError);
  expect((error as AuditPiiError).reason).toBe(reason);
  expect(await storedCount()).toBe(0);
}

beforeAll(() => {
  const emulator = createEmulatorDb();
  holder.db = emulator.db;
  close = emulator.close;
});

beforeEach(async () => {
  await holder.db?.recursiveDelete(auditCollection());
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await close();
});

describe("AUDIT_EVENTS", () => {
  it("liste exactement les 21 événements de la spec", () => {
    expect([...AUDIT_EVENTS].sort()).toEqual(
      [
        "login.google.success",
        "login.google.refused",
        "otp.requested",
        "otp.verify.success",
        "otp.verify.failed",
        "otp.locked",
        "logout",
        "member.added",
        "member.role_changed",
        "member.deactivated",
        "member.reactivated",
        "member.deleted",
        "guest.added",
        "guest.revoked",
        "guest.reactivated",
        "guest.deleted",
        "sessions.revoked",
        "admin.refused",
        "ratelimit.degraded",
        "otp.request.failed",
        "request.ip_unknown",
      ].sort(),
    );
  });
});

describe("appendAuditLog : écriture", () => {
  it("payload { actor: empreinte } accepté ; document { event, payload, occurredAt }", async () => {
    await appendAuditLog("otp.verify.success", { actor: ACTOR }, T0);

    const snapshot = await auditCollection().get();
    expect(snapshot.size).toBe(1);
    expect(snapshot.docs[0]?.data()).toEqual({
      event: "otp.verify.success",
      payload: { actor: ACTOR },
      occurredAt: Timestamp.fromDate(T0),
    });
  });

  it("empreinte contenant 10 chiffres consécutifs : acceptée", async () => {
    expect(DIGEST_WITH_DIGITS).toMatch(/^[0-9a-f]{64}$/);

    await appendAuditLog("sessions.revoked", { actor: DIGEST_WITH_DIGITS }, T0);

    expect(await storedCount()).toBe(1);
  });

  it("compteur réaliste (42) accepté", async () => {
    await appendAuditLog("otp.verify.failed", { attempts: 42 }, T0);

    expect((await auditCollection().get()).docs[0]?.data().payload).toEqual({ attempts: 42 });
  });

  it("nombre juste sous 10^8 (99 999 999) accepté", async () => {
    await appendAuditLog("otp.verify.failed", { attempts: 99_999_999 }, T0);

    expect(await storedCount()).toBe(1);
  });

  it("payload à accesseur : seule la valeur contrôlée est écrite, aucun « @ » en base", async () => {
    let calls = 0;
    const payload = untyped({
      get actor() {
        calls += 1;
        return calls === 1 ? ACTOR : "x@y.example.invalid";
      },
    });

    await appendAuditLog("logout", payload, T0);

    const docs = (await auditCollection().get()).docs;
    expect(docs).toHaveLength(1);
    expect(docs[0]?.data().payload).toEqual({ actor: ACTOR });
    expect(docs.some((doc) => JSON.stringify(doc.data()).includes("@"))).toBe(false);
  });

  it("chaînes, nombres et booléens acceptés (200 caractères, 20 clés)", async () => {
    const payload: AuditPayload = {
      actor: ACTOR,
      attempts: 3,
      success: false,
      note: "x".repeat(200),
    };
    for (let i = 0; i < 16; i += 1) payload[`k${i}`] = i;
    expect(Object.keys(payload)).toHaveLength(20);

    await appendAuditLog("otp.verify.failed", payload, T0);

    expect((await auditCollection().get()).docs[0]?.data().payload).toEqual(payload);
  });

  it("« ratelimit.degraded » avec le seul nom de la limite : accepté", async () => {
    await appendAuditLog("ratelimit.degraded", { limit: "otpRequestEmail" }, T0);

    expect((await auditCollection().get()).docs[0]?.data()).toEqual({
      event: "ratelimit.degraded",
      payload: { limit: "otpRequestEmail" },
      occurredAt: Timestamp.fromDate(T0),
    });
  });

  it("« otp.request.failed » { stage, subject, httpStatus } : accepté", async () => {
    await appendAuditLog(
      "otp.request.failed",
      { stage: "send", subject: ACTOR, httpStatus: 503 },
      T0,
    );

    expect((await auditCollection().get()).docs[0]?.data().payload).toEqual({
      stage: "send",
      subject: ACTOR,
      httpStatus: 503,
    });
  });

  it("« request.ip_unknown » { route } : accepté", async () => {
    await appendAuditLog("request.ip_unknown", { route: "otp.request" }, T0);

    expect((await auditCollection().get()).docs[0]?.data().payload).toEqual({
      route: "otp.request",
    });
  });

  it("événements d’administration : charges { actor, subject, role, previousRole, revokedSessions, action, reason } acceptées", async () => {
    await appendAuditLog(
      "member.role_changed",
      { actor: ACTOR, subject: IP_HASH, role: "viewer", previousRole: "admin" },
      T0,
    );
    await appendAuditLog(
      "sessions.revoked",
      { actor: ACTOR, subject: IP_HASH, revokedSessions: 3 },
      T0,
    );
    await appendAuditLog(
      "admin.refused",
      { actor: ACTOR, subject: IP_HASH, action: "set_role", reason: "last_admin" },
      T0,
    );

    expect(await storedCount()).toBe(3);
  });

  it("clé « description » acceptée (pas de comparaison par sous-chaîne)", async () => {
    await appendAuditLog("login.google.refused", { description: "domaine refusé" }, T0);

    expect(await storedCount()).toBe(1);
  });

  it("clé « ipHash » acceptée", async () => {
    await appendAuditLog("otp.requested", { ipHash: IP_HASH }, T0);

    expect(await storedCount()).toBe(1);
  });

  it("ajout seul : deux appels identiques → deux documents, par create() uniquement", async () => {
    const create = vi.spyOn(DocumentReference.prototype, "create");
    const set = vi.spyOn(DocumentReference.prototype, "set");
    const update = vi.spyOn(DocumentReference.prototype, "update");

    await appendAuditLog("logout", { actor: ACTOR }, T0);
    await appendAuditLog("logout", { actor: ACTOR }, T0);

    const snapshot = await auditCollection().get();
    expect(snapshot.size).toBe(2);
    expect(snapshot.docs[0]?.id).not.toBe(snapshot.docs[1]?.id);
    expect(create).toHaveBeenCalledTimes(2);
    expect(set).not.toHaveBeenCalled();
    expect(update).not.toHaveBeenCalled();
  });

  it("événement inconnu → erreur, rien d'écrit", async () => {
    await expect(
      appendAuditLog("evenement.inconnu" as AuditEvent, { actor: ACTOR }, T0),
    ).rejects.toThrow(/événement d'audit inconnu/);

    expect(await storedCount()).toBe(0);
  });

  it("erreur d'écriture Firestore → propagée", async () => {
    vi.spyOn(DocumentReference.prototype, "create").mockRejectedValueOnce(
      new Error("panne simulée"),
    );

    await expect(appendAuditLog("logout", { actor: ACTOR }, T0)).rejects.toThrow("panne simulée");
  });
});

describe("garde anti-PII : valeurs (rien d'écrit)", () => {
  it.each<[string, unknown, AuditPiiReason]>([
    ["e-mail", "prenom.nom@example.invalid", "at_sign"],
    ["@ pleine largeur", "prenom.nom＠example.invalid", "at_sign"],
    ["10 chiffres (chaîne)", "0612345678", "digits"],
    ["téléphone converti en nombre (612345678)", 612345678, "number_too_large"],
    ["10 chiffres (nombre)", 6123456789, "number_too_large"],
    ["10^8 exactement", 100_000_000, "number_too_large"],
    ["−10^8", -100_000_000, "number_too_large"],
    ["petit nombre à 10 chiffres décimaux", 0.0123456789, "digits"],
    ["chiffres pleine largeur", "０６１２３４５６７８", "digits"],
    ["numéro avec espaces", "06 12 34 56 78", "digits"],
    ["numéro avec points", "06.12.34.56.78", "digits"],
    ["numéro international", "+33 (0)6 12-34-56-78", "digits"],
    ["date-heure dans le payload", "2026-01-05 08:00", "digits"],
    ["201 caractères", "x".repeat(201), "too_long"],
    ["NaN", Number.NaN, "non_finite"],
    ["Infinity", Number.POSITIVE_INFINITY, "non_finite"],
    ["objet imbriqué", { email: "x" }, "type"],
    ["tableau", ["x"], "type"],
    ["null", null, "type"],
    ["undefined", undefined, "type"],
  ])("%s → %s", async (_label, value, reason) => {
    await expectRefused({ actor: ACTOR, value }, reason);
  });

  it("empreinte suivie de @ → at_sign (l'exemption ne couvre que la règle des chiffres)", async () => {
    await expectRefused({ actor: `${ACTOR}@` }, "at_sign");
  });
});

describe("garde anti-PII : clés (rien d'écrit)", () => {
  it.each<[string, AuditPiiReason]>([
    ["prenom@example", "at_sign"],
    ["a0612345678", "digits"],
    ["1abc", "key_format"],
    ["a.b", "key_format"],
    ["__name__", "key_format"],
    ["a-b", "key_format"],
    ["a".repeat(41), "key_format"],
    ["", "key_format"],
  ])("clé %j → %s", async (key, reason) => {
    await expectRefused({ [key]: "x" }, reason);
  });

  it.each([
    "email",
    "mail",
    "phone",
    "tel",
    "telephone",
    "rpps",
    "token",
    "password",
    "secret",
    "ip",
    "EMAIL",
    "Ip",
    "Telephone",
  ])("clé interdite %j → forbidden_key", async (key) => {
    await expectRefused({ [key]: ACTOR }, "forbidden_key");
  });

  it("clé Symbol → symbol_key", async () => {
    await expectRefused(
      { actor: ACTOR, [Symbol("cache")]: "prenom.nom@example.invalid" },
      "symbol_key",
    );
  });

  it("21 clés → too_many_keys", async () => {
    const payload: Record<string, number> = {};
    for (let i = 0; i < 21; i += 1) payload[`k${i}`] = i;

    await expectRefused(payload, "too_many_keys");
  });
});

describe("garde anti-PII : payload", () => {
  it.each<[string, unknown]>([
    ["null", null],
    ["tableau", [ACTOR]],
    ["chaîne", ACTOR],
    ["date", new Date(0)],
  ])("payload %s → type", async (_label, payload) => {
    await expectRefused(payload, "type");
  });

  it("le message de l'erreur ne contient ni la clé ni la valeur refusée", async () => {
    const error: unknown = await appendAuditLog(
      "logout",
      untyped({ "prenom@example": "prenom.nom@example.invalid" }),
      T0,
    ).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(AuditPiiError);
    const message = (error as AuditPiiError).message;
    expect(message).not.toContain("prenom");
    expect(message).not.toContain("example");
    expect(message).toBe("payload d'audit refusé : donnée personnelle ou format interdit.");
  });
});
