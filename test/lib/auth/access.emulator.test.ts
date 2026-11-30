import { DocumentReference, type Firestore } from "firebase-admin/firestore";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import { endSession, resolveAccess, resolveIdentity } from "@/lib/auth/access";
import { createSession } from "@/lib/auth/session";
import { COLLECTIONS } from "@/lib/firestore/collections";
import { sha256Hex } from "@/lib/security/crypto";
import { subjectKeyFor } from "@/lib/security/pii";

import { createEmulatorDb } from "../../helpers/emulator-db";

const holder = vi.hoisted(() => ({ db: undefined as Firestore | undefined }));
const getDbMock = vi.hoisted(() =>
  vi.fn(() => {
    if (!holder.db) throw new Error("base d'émulateur non initialisée");
    return holder.db;
  }),
);
vi.mock("@/lib/firestore/admin", () => ({ getDb: getDbMock }));

// Données fictives (règle n° 8).
const PEPPER = "p".repeat(32);
const MEMBER = "membre.test@medere.fr";
const GUEST = "invite.test@novetude.com";
const MEMBER_KEY = subjectKeyFor(MEMBER, PEPPER) as string;
const GUEST_KEY = subjectKeyFor(GUEST, PEPPER) as string;
const ADMIN_KEY = sha256Hex("sujet-test-admin");
const DAY = 24 * 60 * 60 * 1000;
const T0 = new Date("2026-01-05T08:00:00.000Z");
const at = (days: number) => new Date(T0.getTime() + days * DAY);

let close: () => Promise<void>;

function db(): Firestore {
  if (!holder.db) throw new Error("base d'émulateur non initialisée");
  return holder.db;
}

async function setMember(data: Record<string, unknown>) {
  await db()
    .collection(COLLECTIONS.members)
    .doc(MEMBER_KEY)
    .set({ email: MEMBER, updatedBy: ADMIN_KEY, updatedAt: T0, ...data });
}

async function setGuest(data: Record<string, unknown>) {
  await db()
    .collection(COLLECTIONS.guests)
    .doc(GUEST_KEY)
    .set({ email: GUEST, addedBy: ADMIN_KEY, addedAt: T0, ...data });
}

async function memberToken() {
  return (await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0)).token;
}

async function guestToken() {
  return (await createSession({ subjectType: "guest", subjectKey: GUEST_KEY }, T0)).token;
}

async function sessionsOf(subjectKey: string) {
  return (await db().collection(COLLECTIONS.sessions).where("subjectKey", "==", subjectKey).get())
    .size;
}

beforeAll(() => {
  const emulator = createEmulatorDb();
  holder.db = emulator.db;
  close = emulator.close;
});

beforeEach(async () => {
  for (const name of [COLLECTIONS.members, COLLECTIONS.guests, COLLECTIONS.sessions]) {
    await db().recursiveDelete(db().collection(name));
  }
  await setMember({ role: "editor", active: true });
  await setGuest({ status: "active" });
  getDbMock.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await close();
});

describe("resolveIdentity : accès accordé", () => {
  it.each(["admin", "editor", "viewer"])(
    "membre actif (%s) → rôle relu dans members, adresse pour l'affichage",
    async (role) => {
      await setMember({ role, active: true });
      const token = await memberToken();

      const result = await resolveIdentity(token, at(1));

      expect(result).toMatchObject({ ok: true, role, email: MEMBER });
      expect(result.ok && result.session.subjectKey).toBe(MEMBER_KEY);
    },
  );

  it("invité actif → rôle guest relu dans guests", async () => {
    const token = await guestToken();

    expect(await resolveIdentity(token, at(1))).toMatchObject({
      ok: true,
      role: "guest",
      email: GUEST,
    });
  });

  it("rétrogradation prise en compte à la requête suivante (aucun rôle en session)", async () => {
    const token = await memberToken();
    await setMember({ role: "admin", active: true });
    expect(await resolveIdentity(token, at(1))).toMatchObject({ role: "admin" });

    await setMember({ role: "viewer", active: true });

    expect(await resolveIdentity(token, at(1))).toMatchObject({ role: "viewer" });
  });
});

describe("resolveIdentity : refus", () => {
  it.each<[string, string | undefined]>([
    ["sans cookie", undefined],
    ["cookie mal formé", "abc"],
    ["cookie inconnu", "A".repeat(43)],
  ])("%s → no_session, sans lecture Firestore inutile", async (_label, token) => {
    expect(await resolveIdentity(token, at(1))).toEqual({ ok: false, reason: "no_session" });
  });

  it("session expirée (membre inactif 30 jours) → no_session", async () => {
    const token = await memberToken();

    expect(await resolveIdentity(token, at(30))).toEqual({ ok: false, reason: "no_session" });
  });

  it("au-delà du plafond absolu de 90 jours → no_session", async () => {
    const token = await guestToken();

    expect(await resolveIdentity(token, at(90))).toEqual({ ok: false, reason: "no_session" });
  });

  it.each<[string, Record<string, unknown> | null]>([
    ["désactivé", { role: "editor", active: false }],
    ["rôle invalide", { role: "guest", active: true }],
    ["adresse absente", { role: "editor", active: true, email: 42 }],
    ["supprimé", null],
  ])(
    "membre %s entre deux requêtes → inactive et TOUTES ses sessions révoquées",
    async (_label, data) => {
      const token = await memberToken();
      await memberToken(); // seconde session (autre appareil)
      expect((await resolveIdentity(token, at(1))).ok).toBe(true);

      if (data === null) await db().collection(COLLECTIONS.members).doc(MEMBER_KEY).delete();
      else await setMember(data);

      expect(await resolveIdentity(token, at(1))).toEqual({ ok: false, reason: "inactive" });
      expect(await sessionsOf(MEMBER_KEY)).toBe(0);
    },
  );

  it.each<[string, Record<string, unknown> | null]>([
    ["révoqué", { status: "revoked" }],
    ["statut inconnu", { status: "pending" }],
    ["supprimé", null],
  ])("invité %s → inactive et toutes ses sessions révoquées", async (_label, data) => {
    const token = await guestToken();
    await guestToken();

    if (data === null) await db().collection(COLLECTIONS.guests).doc(GUEST_KEY).delete();
    else await setGuest(data);

    expect(await resolveIdentity(token, at(1))).toEqual({ ok: false, reason: "inactive" });
    expect(await sessionsOf(GUEST_KEY)).toBe(0);
  });

  it("erreur Firestore → error (jamais d'accès), console.error à texte fixe", async () => {
    const token = await memberToken();
    const consoleError = vi.spyOn(console, "error").mockImplementation(() => undefined);
    vi.spyOn(DocumentReference.prototype, "get").mockRejectedValue(
      new Error("panne avec membre.test@medere.fr"),
    );

    expect(await resolveIdentity(token, at(1))).toEqual({ ok: false, reason: "error" });
    expect(consoleError).toHaveBeenCalledWith("Erreur de vérification de session.");
    expect(consoleError.mock.calls.flat().join(" ")).not.toContain("@");
  });
});

describe("resolveAccess : matrice des droits", () => {
  it.each<[string, string, boolean]>([
    ["guest", "read", true],
    ["guest", "manageAccess", false],
    ["guest", "editTargets", false],
    ["viewer", "read", true],
    ["viewer", "manageAccess", false],
    ["editor", "editTargets", true],
    ["editor", "manageAccess", false],
    ["admin", "manageAccess", true],
  ])("%s sur %s → %s", async (role, action, allowed) => {
    const token = role === "guest" ? await guestToken() : await memberToken();
    if (role !== "guest") await setMember({ role, active: true });

    const result = await resolveAccess(
      await resolveIdentity(token, at(1)),
      action as Parameters<typeof resolveAccess>[1],
    );

    expect(result.ok ? true : result.reason).toBe(allowed ? true : "forbidden");
  });

  it("identité refusée → refus transmis tel quel", async () => {
    expect(resolveAccess({ ok: false, reason: "inactive" }, "read")).toEqual({
      ok: false,
      reason: "inactive",
    });
  });
});

describe("endSession (déconnexion)", () => {
  it("révoque la session et rend le sujet ; le même cookie est ensuite refusé", async () => {
    const token = await guestToken();

    expect(await endSession(token, at(1))).toBe(GUEST_KEY);
    expect(await resolveIdentity(token, at(1))).toEqual({ ok: false, reason: "no_session" });
  });

  it("membre et invité : même déroulé", async () => {
    const token = await memberToken();

    expect(await endSession(token, at(1))).toBe(MEMBER_KEY);
    expect(await resolveIdentity(token, at(1))).toEqual({ ok: false, reason: "no_session" });
  });

  it.each([undefined, "abc", "A".repeat(43)])("cookie %j sans session → null", async (token) => {
    expect(await endSession(token, at(1))).toBeNull();
  });
});
