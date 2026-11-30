import { DocumentReference, type Firestore, Timestamp } from "firebase-admin/firestore";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { verifyTeamLogin } from "@/lib/auth/google";
import {
  type GoogleIdentity,
  GoogleTokenError,
  GoogleTokenUnavailableError,
} from "@/lib/auth/google-token";
import { COLLECTIONS } from "@/lib/firestore/collections";
import { sha256Hex } from "@/lib/security/crypto";
import { subjectKeyFor } from "@/lib/security/pii";

import { createEmulatorDb } from "../../helpers/emulator-db";

const holder = vi.hoisted(() => ({ db: undefined as Firestore | undefined }));
vi.mock("@/lib/firestore/admin", () => ({
  getDb: () => {
    if (!holder.db) throw new Error("base d'émulateur non initialisée");
    return holder.db;
  },
}));

// Données fictives (règle n° 8).
const PEPPER = "p".repeat(32);
const MEMBER = "membre.test@medere.fr";
const MEMBER_KEY = subjectKeyFor(MEMBER, PEPPER) as string;
const NONCE = "N".repeat(43);
const ADMIN_KEY = sha256Hex("sujet-test-admin");
const T0 = new Date("2026-01-05T08:00:00.000Z");
const T0_S = T0.getTime() / 1000;

let close: () => Promise<void>;

function db(): Firestore {
  if (!holder.db) throw new Error("base d'émulateur non initialisée");
  return holder.db;
}

function identity(overrides: Partial<GoogleIdentity> = {}): GoogleIdentity {
  return {
    email: MEMBER,
    emailVerified: true,
    hostedDomain: "medere.fr",
    nonce: NONCE,
    issuedAt: T0_S - 10,
    ...overrides,
  };
}

function deps(value: GoogleIdentity | Error) {
  return {
    pepper: PEPPER,
    now: T0,
    verifyIdToken: vi.fn(async () => {
      if (value instanceof Error) throw value;
      return value;
    }),
  };
}

async function seedMember(email: string, data: Record<string, unknown>) {
  await db()
    .collection(COLLECTIONS.members)
    .doc(subjectKeyFor(email, PEPPER) as string)
    .set({ email, updatedBy: ADMIN_KEY, updatedAt: T0, ...data });
}

beforeAll(() => {
  const emulator = createEmulatorDb();
  holder.db = emulator.db;
  close = emulator.close;
});

async function nonceDocs() {
  return (await db().collection(COLLECTIONS.loginNonces).get()).docs;
}

beforeEach(async () => {
  await db().recursiveDelete(db().collection(COLLECTIONS.members));
  await db().recursiveDelete(db().collection(COLLECTIONS.loginNonces));
  await seedMember(MEMBER, { role: "admin", active: true });
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await close();
});

describe("verifyTeamLogin", () => {
  it.each(["admin", "editor", "viewer"])("membre actif (%s) → ok, subjectKey", async (role) => {
    await seedMember(MEMBER, { role, active: true });

    expect(await verifyTeamLogin("jeton", NONCE, deps(identity()))).toEqual({
      ok: true,
      subjectKey: MEMBER_KEY,
    });
  });

  it("adresse normalisée (casse) → même membre", async () => {
    expect(
      await verifyTeamLogin("jeton", NONCE, deps(identity({ email: "Membre.Test@MEDERE.fr" }))),
    ).toEqual({ ok: true, subjectKey: MEMBER_KEY });
  });

  it("le jeton reçu est transmis au vérificateur", async () => {
    const d = deps(identity());

    await verifyTeamLogin("jeton-recu", NONCE, d);

    expect(d.verifyIdToken).toHaveBeenCalledWith("jeton-recu");
  });

  it.each<[string, GoogleIdentity | Error, string | undefined, string]>([
    ["jeton refusé par le vérificateur", new GoogleTokenError(), NONCE, "invalid_token"],
    ["erreur quelconque du vérificateur", new Error("panne"), NONCE, "invalid_token"],
    [
      "certificats Google indisponibles",
      new GoogleTokenUnavailableError(),
      NONCE,
      "google_unavailable",
    ],
    ["iat de plus de 10 min", identity({ issuedAt: T0_S - 601 }), NONCE, "nonce"],
    ["iat absent", identity({ issuedAt: undefined }), NONCE, "nonce"],
    ["nonce attendu absent (pas de cookie)", identity(), undefined, "nonce"],
    ["nonce du jeton absent", identity({ nonce: undefined }), NONCE, "nonce"],
    ["nonce différent", identity({ nonce: "X".repeat(43) }), NONCE, "nonce"],
    ["email_verified faux", identity({ emailVerified: false }), NONCE, "unverified"],
    ["email_verified absent", identity({ emailVerified: undefined }), NONCE, "unverified"],
    ["hd absent", identity({ hostedDomain: undefined }), NONCE, "domain"],
    ["hd différent", identity({ hostedDomain: "example.invalid" }), NONCE, "domain"],
    ["hd en sous-domaine", identity({ hostedDomain: "sub.medere.fr" }), NONCE, "domain"],
    [
      "adresse d'un autre domaine (hd correct)",
      identity({ email: "prenom.nom@example.invalid" }),
      NONCE,
      "domain",
    ],
    ["adresse absente", identity({ email: undefined }), NONCE, "domain"],
    ["adresse invalide", identity({ email: "a@b@medere.fr" }), NONCE, "domain"],
  ])("%s → refus %s", async (_label, value, expectedNonce, reason) => {
    expect(await verifyTeamLogin("jeton", expectedNonce, deps(value))).toEqual({
      ok: false,
      reason,
    });
  });

  it("membre absent de la liste blanche → not_member, avec l'empreinte", async () => {
    const other = "autre.membre@medere.fr";

    expect(await verifyTeamLogin("jeton", NONCE, deps(identity({ email: other })))).toEqual({
      ok: false,
      reason: "not_member",
      subjectKey: subjectKeyFor(other, PEPPER),
    });
  });

  it.each<[string, Record<string, unknown>]>([
    ["désactivé", { role: "admin", active: false }],
    ["champ active absent", { role: "admin" }],
    ["rôle invalide", { role: "guest", active: true }],
    ["rôle absent", { active: true }],
  ])("membre %s → inactive, avec l'empreinte", async (_label, data) => {
    await db().collection(COLLECTIONS.members).doc(MEMBER_KEY).set(data);

    expect(await verifyTeamLogin("jeton", NONCE, deps(identity()))).toEqual({
      ok: false,
      reason: "inactive",
      subjectKey: MEMBER_KEY,
    });
  });

  it("aucun refus avant le nonce ne lit Firestore (jeton invalide)", async () => {
    await db().recursiveDelete(db().collection(COLLECTIONS.members));

    expect(await verifyTeamLogin("jeton", NONCE, deps(new GoogleTokenError()))).toEqual({
      ok: false,
      reason: "invalid_token",
    });
  });
});

describe("verifyTeamLogin : nonce à usage unique côté serveur", () => {
  it("même jeton rejoué deux fois → ok puis nonce", async () => {
    expect(await verifyTeamLogin("jeton", NONCE, deps(identity()))).toEqual({
      ok: true,
      subjectKey: MEMBER_KEY,
    });
    expect(await verifyTeamLogin("jeton", NONCE, deps(identity()))).toEqual({
      ok: false,
      reason: "nonce",
    });
  });

  it("deux appels simultanés avec le même nonce → un seul ok", async () => {
    const results = await Promise.all([
      verifyTeamLogin("jeton", NONCE, deps(identity())),
      verifyTeamLogin("jeton", NONCE, deps(identity())),
    ]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([{ ok: false, reason: "nonce" }]);
  });

  it("document login_nonces/{sha256(nonce)} = { expiresAt: now + 2 h } ; ni nonce en clair ni adresse", async () => {
    await verifyTeamLogin("jeton", NONCE, deps(identity()));

    const docs = await nonceDocs();
    expect(docs).toHaveLength(1);
    expect(docs[0]?.id).toBe(sha256Hex(NONCE));
    expect(docs[0]?.data()).toEqual({
      expiresAt: Timestamp.fromDate(new Date(T0.getTime() + 2 * 60 * 60 * 1000)),
    });
    const raw = JSON.stringify({ id: docs[0]?.id, data: docs[0]?.data() });
    expect(raw).not.toContain(NONCE);
    expect(raw).not.toContain("@");
    expect(raw).not.toContain("membre.test");
  });

  it.each<[string, GoogleIdentity]>([
    ["hors domaine", identity({ email: "prenom.nom@example.invalid" })],
    ["hd différent", identity({ hostedDomain: "example.invalid" })],
    ["email non vérifié", identity({ emailVerified: false })],
    ["iat trop ancien", identity({ issuedAt: T0_S - 601 })],
    ["nonce différent", identity({ nonce: "X".repeat(43) })],
  ])("%s → aucun document login_nonces créé", async (_label, value) => {
    expect((await verifyTeamLogin("jeton", NONCE, deps(value))).ok).toBe(false);

    expect(await nonceDocs()).toHaveLength(0);
  });

  it("iat d'exactement 10 min → accepté (frontière)", async () => {
    expect(
      (await verifyTeamLogin("jeton", NONCE, deps(identity({ issuedAt: T0_S - 600 })))).ok,
    ).toBe(true);
  });

  it("membre absent : le nonce est quand même consommé (avant la lecture de members)", async () => {
    await verifyTeamLogin("jeton", NONCE, deps(identity({ email: "autre.membre@medere.fr" })));

    expect(await nonceDocs()).toHaveLength(1);
  });

  it("erreur Firestore autre que « existe déjà » à la consommation → exception, pas nonce", async () => {
    vi.spyOn(DocumentReference.prototype, "create").mockRejectedValueOnce(new Error("panne"));

    await expect(verifyTeamLogin("jeton", NONCE, deps(identity()))).rejects.toThrow("panne");
  });
});
