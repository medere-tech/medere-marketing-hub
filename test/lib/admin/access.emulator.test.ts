import { DocumentReference, type Firestore } from "firebase-admin/firestore";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  addMember,
  deleteGuest,
  deleteMember,
  inviteGuest,
  LIST_LIMIT,
  listAccess,
  reinviteGuest,
  revokeGuest,
  revokeSubjectSessions,
  setMemberActive,
  setMemberRole,
} from "@/lib/admin/access";
import { resolveIdentity } from "@/lib/auth/access";
import { createSession } from "@/lib/auth/session";
import { COLLECTIONS } from "@/lib/firestore/collections";
import { sha256Hex } from "@/lib/security/crypto";

import { createEmulatorDb } from "../../helpers/emulator-db";

const holder = vi.hoisted(() => ({
  db: undefined as Firestore | undefined,
  /** Révocation des sessions forcée en échec (traçabilité). */
  failRevocation: false,
  /** Échec à partir du n-ième appel de révocation (1 = le premier). */
  failFromCall: undefined as number | undefined,
  revokeCalls: 0,
  /** Action exécutée juste avant la révocation (course simulée). */
  beforeRevoke: undefined as (() => Promise<void>) | undefined,
}));
vi.mock("@/lib/auth/session", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/session")>();
  return {
    ...actual,
    revokeAllForSubject: async (subjectKey: string) => {
      const before = holder.beforeRevoke;
      holder.beforeRevoke = undefined;
      if (before) await before();
      holder.revokeCalls += 1;
      if (
        holder.failRevocation ||
        (holder.failFromCall !== undefined && holder.revokeCalls >= holder.failFromCall)
      ) {
        throw new Error("révocation incomplète");
      }
      return actual.revokeAllForSubject(subjectKey);
    },
  };
});
vi.mock("@/lib/firestore/admin", () => ({
  getDb: () => {
    if (!holder.db) throw new Error("base d'émulateur non initialisée");
    return holder.db;
  },
}));
// Le poivre est lu par subjectKeyFor via les fonctions : on le passe explicitement.
const PEPPER = "p".repeat(32);

// Données fictives (règle n° 8).
const ADMIN = "admin.test@medere.fr";
const ADMIN_2 = "admin.deux@medere.fr";
const MEMBER = "membre.test@medere.fr";
const GUEST = "invite.test@novetude.com";
const T0 = new Date("2026-01-05T08:00:00.000Z");
const DAY = 24 * 60 * 60 * 1000;
const at = (days: number) => new Date(T0.getTime() + days * DAY);

let close: () => Promise<void>;

function db(): Firestore {
  if (!holder.db) throw new Error("base d'émulateur non initialisée");
  return holder.db;
}

const { subjectKeyFor } = await import("@/lib/security/pii");
const key = (email: string) => subjectKeyFor(email, PEPPER) as string;
const ADMIN_KEY = key(ADMIN);
const ADMIN_2_KEY = key(ADMIN_2);
const MEMBER_KEY = key(MEMBER);
const GUEST_KEY = key(GUEST);
const ctx = (actor = ADMIN_KEY, now = T0) => ({ actor, now, pepper: PEPPER });

async function seedMember(email: string, role: string, active = true) {
  await db().collection(COLLECTIONS.members).doc(key(email)).set({
    email,
    role,
    active,
    createdBy: ADMIN_KEY,
    createdAt: T0,
    updatedBy: ADMIN_KEY,
    updatedAt: T0,
  });
}

async function memberDoc(subjectKey: string) {
  return (await db().collection(COLLECTIONS.members).doc(subjectKey).get()).data();
}

async function guestDoc(subjectKey: string) {
  return (await db().collection(COLLECTIONS.guests).doc(subjectKey).get()).data();
}

async function sessionsOf(subjectKey: string) {
  return (await db().collection(COLLECTIONS.sessions).where("subjectKey", "==", subjectKey).get())
    .size;
}

async function activeAdmins() {
  return (
    await db()
      .collection(COLLECTIONS.members)
      .where("role", "==", "admin")
      .where("active", "==", true)
      .get()
  ).size;
}

async function auditEntries() {
  return (await db().collection(COLLECTIONS.auditLog).get()).docs.map((doc) => doc.data());
}

async function auditOf(event: string) {
  return (await auditEntries())
    .filter((entry) => entry.event === event)
    .map((entry) => entry.payload as Record<string, unknown>);
}

beforeAll(() => {
  const emulator = createEmulatorDb();
  holder.db = emulator.db;
  close = emulator.close;
});

beforeEach(async () => {
  holder.failRevocation = false;
  holder.failFromCall = undefined;
  holder.revokeCalls = 0;
  holder.beforeRevoke = undefined;
  for (const name of Object.values(COLLECTIONS)) {
    await db().recursiveDelete(db().collection(name));
  }
  await seedMember(ADMIN, "admin");
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await close();
});

describe("addMember", () => {
  it("adresse @medere.fr normalisée → membre actif, traçabilité, audit member.added (empreintes)", async () => {
    expect(await addMember("  Membre.Test@MEDERE.fr ", "editor", ctx())).toEqual({ ok: true });

    expect(await memberDoc(MEMBER_KEY)).toEqual({
      email: MEMBER,
      role: "editor",
      active: true,
      createdBy: ADMIN_KEY,
      createdAt: expect.anything(),
      updatedBy: ADMIN_KEY,
      updatedAt: expect.anything(),
    });
    expect(await auditOf("member.added")).toEqual([
      { actor: ADMIN_KEY, subject: MEMBER_KEY, role: "editor", revokedSessions: 0 },
    ]);
  });

  it.each(["prenom.nom@example.invalid", "x@novetude.com", "x@sub.medere.fr", "a@b@medere.fr", ""])(
    "domaine ou adresse refusé (%j) → invalid_email, rien d'écrit, admin.refused",
    async (email) => {
      expect(await addMember(email, "viewer", ctx())).toEqual({
        ok: false,
        reason: "invalid_email",
      });
      expect((await db().collection(COLLECTIONS.members).get()).size).toBe(1);
      expect(await auditOf("admin.refused")).toEqual([
        { actor: ADMIN_KEY, action: "add_member", reason: "invalid_email" },
      ]);
    },
  );

  it("adresse déjà présente → exists", async () => {
    await seedMember(MEMBER, "viewer");

    expect(await addMember(MEMBER, "admin", ctx())).toEqual({ ok: false, reason: "exists" });
    expect((await memberDoc(MEMBER_KEY))?.role).toBe("viewer");
  });

  it("erreur Firestore autre que « existe déjà » → propagée (jamais prise pour exists)", async () => {
    vi.spyOn(DocumentReference.prototype, "create").mockRejectedValueOnce(new Error("panne"));

    await expect(addMember(MEMBER, "viewer", ctx())).rejects.toThrow("panne");
  });

  it("un admin peut nommer un autre admin", async () => {
    expect(await addMember(ADMIN_2, "admin", ctx())).toEqual({ ok: true });
    expect((await memberDoc(ADMIN_2_KEY))?.role).toBe("admin");
  });
});

describe("setMemberRole", () => {
  it("change le rôle, audit member.role_changed { role, previousRole }", async () => {
    await seedMember(MEMBER, "viewer");

    expect(await setMemberRole(MEMBER_KEY, "editor", ctx())).toEqual({ ok: true });

    expect((await memberDoc(MEMBER_KEY))?.role).toBe("editor");
    expect(await auditOf("member.role_changed")).toEqual([
      { actor: ADMIN_KEY, subject: MEMBER_KEY, role: "editor", previousRole: "viewer" },
    ]);
  });

  it("auto-rétrogradation refusée (self), rien d'écrit", async () => {
    await seedMember(ADMIN_2, "admin");

    expect(await setMemberRole(ADMIN_KEY, "viewer", ctx())).toEqual({ ok: false, reason: "self" });
    expect((await memberDoc(ADMIN_KEY))?.role).toBe("admin");
    expect(await auditOf("admin.refused")).toEqual([
      { actor: ADMIN_KEY, subject: ADMIN_KEY, action: "set_role", reason: "self" },
    ]);
  });

  it("dernier admin actif protégé (rétrogradé par un admin inactif pris comme acteur)", async () => {
    // Acteur fictif : l'unique admin actif ne peut pas être rétrogradé.
    expect(await setMemberRole(ADMIN_KEY, "viewer", ctx(sha256Hex("autre-acteur")))).toEqual({
      ok: false,
      reason: "last_admin",
    });
    expect((await memberDoc(ADMIN_KEY))?.role).toBe("admin");
  });

  it("un admin inactif ne compte pas : le dernier admin ACTIF reste protégé", async () => {
    await seedMember(ADMIN_2, "admin", false);

    expect(await setMemberRole(ADMIN_KEY, "editor", ctx(ADMIN_2_KEY))).toEqual({
      ok: false,
      reason: "last_admin",
    });
  });

  it("deux admins actifs : l'un peut rétrograder l'autre", async () => {
    await seedMember(ADMIN_2, "admin");

    expect(await setMemberRole(ADMIN_2_KEY, "viewer", ctx())).toEqual({ ok: true });
  });

  it("DEUX rétrogradations croisées simultanées → une seule réussit, il reste un admin actif", async () => {
    await seedMember(ADMIN_2, "admin");

    const results = await Promise.all([
      setMemberRole(ADMIN_2_KEY, "viewer", ctx(ADMIN_KEY)),
      setMemberRole(ADMIN_KEY, "viewer", ctx(ADMIN_2_KEY)),
    ]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([{ ok: false, reason: "last_admin" }]);
    const admins = await db()
      .collection(COLLECTIONS.members)
      .where("role", "==", "admin")
      .where("active", "==", true)
      .get();
    expect(admins.size).toBe(1);
  });

  it("membre inconnu → not_found", async () => {
    expect(await setMemberRole(MEMBER_KEY, "viewer", ctx())).toEqual({
      ok: false,
      reason: "not_found",
    });
  });
});

describe("setMemberActive", () => {
  it("désactivation → toutes les sessions révoquées, audit member.deactivated { revokedSessions }", async () => {
    await seedMember(MEMBER, "editor");
    const { token } = await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);
    await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);

    expect(await setMemberActive(MEMBER_KEY, false, ctx())).toEqual({ ok: true });

    expect((await memberDoc(MEMBER_KEY))?.active).toBe(false);
    expect(await sessionsOf(MEMBER_KEY)).toBe(0);
    expect(await resolveIdentity(token, at(1))).toEqual({ ok: false, reason: "no_session" });
    expect(await auditOf("member.deactivated")).toEqual([
      { actor: ADMIN_KEY, subject: MEMBER_KEY, revokedSessions: 2 },
    ]);
  });

  it("réactivation sans créer de session, audit member.reactivated", async () => {
    await seedMember(MEMBER, "editor", false);

    expect(await setMemberActive(MEMBER_KEY, true, ctx())).toEqual({ ok: true });

    expect((await memberDoc(MEMBER_KEY))?.active).toBe(true);
    expect(await sessionsOf(MEMBER_KEY)).toBe(0);
    expect(await auditOf("member.reactivated")).toEqual([
      { actor: ADMIN_KEY, subject: MEMBER_KEY, revokedSessions: 0 },
    ]);
  });

  it("auto-désactivation refusée (self)", async () => {
    await seedMember(ADMIN_2, "admin");

    expect(await setMemberActive(ADMIN_KEY, false, ctx())).toEqual({ ok: false, reason: "self" });
    expect((await memberDoc(ADMIN_KEY))?.active).toBe(true);
  });

  it("désactivation du dernier admin actif refusée", async () => {
    expect(await setMemberActive(ADMIN_KEY, false, ctx(sha256Hex("autre-acteur")))).toEqual({
      ok: false,
      reason: "last_admin",
    });
  });

  it("deux désactivations croisées simultanées → une seule réussit", async () => {
    await seedMember(ADMIN_2, "admin");

    const results = await Promise.all([
      setMemberActive(ADMIN_2_KEY, false, ctx(ADMIN_KEY)),
      setMemberActive(ADMIN_KEY, false, ctx(ADMIN_2_KEY)),
    ]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([{ ok: false, reason: "last_admin" }]);
    expect(await activeAdmins()).toBe(1);
  });

  it("rétrogradation de A2 croisée avec désactivation de A → exactement un admin actif", async () => {
    await seedMember(ADMIN_2, "admin");

    const results = await Promise.all([
      setMemberRole(ADMIN_2_KEY, "viewer", ctx(ADMIN_KEY)),
      setMemberActive(ADMIN_KEY, false, ctx(ADMIN_2_KEY)),
    ]);

    expect(results.filter((result) => result.ok)).toHaveLength(1);
    expect(results.filter((result) => !result.ok)).toEqual([{ ok: false, reason: "last_admin" }]);
    expect(await activeAdmins()).toBe(1);
  });

  it("membre inconnu → not_found", async () => {
    expect(await setMemberActive(MEMBER_KEY, false, ctx())).toEqual({
      ok: false,
      reason: "not_found",
    });
  });
});

describe("setMemberActive(true) sur un membre déjà actif", () => {
  it("→ exists, session conservée, aucune purge, admin.refused sans revokedSessions", async () => {
    await seedMember(MEMBER, "viewer");
    const { token } = await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);

    expect(await setMemberActive(MEMBER_KEY, true, ctx())).toEqual({ ok: false, reason: "exists" });

    expect(holder.revokeCalls).toBe(0);
    expect((await resolveIdentity(token, at(1))).ok).toBe(true);
    expect(await auditOf("admin.refused")).toEqual([
      { actor: ADMIN_KEY, subject: MEMBER_KEY, action: "set_active", reason: "exists" },
    ]);
  });
});

describe("revokeSubjectSessions (ordinateur perdu)", () => {
  it("membre : sessions fermées sans désactiver, audit sessions.revoked", async () => {
    await seedMember(MEMBER, "viewer");
    await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);

    expect(await revokeSubjectSessions("member", MEMBER_KEY, ctx())).toEqual({ ok: true });

    expect(await sessionsOf(MEMBER_KEY)).toBe(0);
    expect((await memberDoc(MEMBER_KEY))?.active).toBe(true);
    expect(await auditOf("sessions.revoked")).toEqual([
      { actor: ADMIN_KEY, subject: MEMBER_KEY, revokedSessions: 1 },
    ]);
  });

  it("invité : sessions fermées sans révoquer l'invité", async () => {
    await inviteGuest(GUEST, ctx());
    await createSession({ subjectType: "guest", subjectKey: GUEST_KEY }, T0);

    expect(await revokeSubjectSessions("guest", GUEST_KEY, ctx())).toEqual({ ok: true });

    expect(await sessionsOf(GUEST_KEY)).toBe(0);
    expect((await guestDoc(GUEST_KEY))?.status).toBe("active");
  });

  it("sujet inconnu → not_found", async () => {
    expect(await revokeSubjectSessions("guest", GUEST_KEY, ctx())).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(holder.revokeCalls).toBe(0);
  });
});

describe("deleteMember (droit à l'effacement)", () => {
  it("membre actif → refus not_inactive", async () => {
    await seedMember(MEMBER, "viewer");

    expect(await deleteMember(MEMBER_KEY, ctx())).toEqual({ ok: false, reason: "not_inactive" });
    expect(await memberDoc(MEMBER_KEY)).toBeDefined();
  });

  it("membre inactif → document supprimé, audit member.deleted (empreintes seulement)", async () => {
    await seedMember(MEMBER, "viewer", false);

    expect(await deleteMember(MEMBER_KEY, ctx())).toEqual({ ok: true });

    expect(await memberDoc(MEMBER_KEY)).toBeUndefined();
    expect(await auditOf("member.deleted")).toEqual([
      { actor: ADMIN_KEY, subject: MEMBER_KEY, revokedSessions: 0 },
    ]);
  });

  it("soi-même → self ; inconnu → not_found", async () => {
    expect(await deleteMember(ADMIN_KEY, ctx())).toEqual({ ok: false, reason: "self" });
    expect(await deleteMember(MEMBER_KEY, ctx())).toEqual({ ok: false, reason: "not_found" });
    expect(holder.revokeCalls).toBe(0);
  });
});

describe("invités", () => {
  it("inviteGuest : @novetude.com normalisée → active, audit guest.added", async () => {
    expect(await inviteGuest(" Invite.Test@NOVETUDE.com", ctx())).toEqual({ ok: true });

    expect(await guestDoc(GUEST_KEY)).toEqual({
      email: GUEST,
      status: "active",
      addedBy: ADMIN_KEY,
      addedAt: expect.anything(),
      updatedBy: ADMIN_KEY,
      updatedAt: expect.anything(),
    });
    expect(await auditOf("guest.added")).toEqual([
      { actor: ADMIN_KEY, subject: GUEST_KEY, revokedSessions: 0 },
    ]);
  });

  it.each(["prenom.nom@example.invalid", "x@medere.fr", "x@gmail.com", "x@novetude.com.evil.io"])(
    "domaine refusé (%s) → invalid_email",
    async (email) => {
      expect(await inviteGuest(email, ctx())).toEqual({ ok: false, reason: "invalid_email" });
      expect((await db().collection(COLLECTIONS.guests).get()).size).toBe(0);
    },
  );

  it("invité déjà actif → exists", async () => {
    await inviteGuest(GUEST, ctx());

    expect(await inviteGuest(GUEST, ctx())).toEqual({ ok: false, reason: "exists" });
  });

  it("revokeGuest : statut revoked, sessions et code en cours supprimés, requête suivante refusée", async () => {
    await inviteGuest(GUEST, ctx());
    const { token } = await createSession({ subjectType: "guest", subjectKey: GUEST_KEY }, T0);
    await db().collection(COLLECTIONS.otp).doc(GUEST_KEY).set({ codeHash: "x", attempts: 0 });

    expect(await revokeGuest(GUEST_KEY, ctx())).toEqual({ ok: true });

    expect((await guestDoc(GUEST_KEY))?.status).toBe("revoked");
    expect(await sessionsOf(GUEST_KEY)).toBe(0);
    expect((await db().collection(COLLECTIONS.otp).doc(GUEST_KEY).get()).exists).toBe(false);
    expect(await resolveIdentity(token, at(1))).toEqual({ ok: false, reason: "no_session" });
    expect(await auditOf("guest.revoked")).toEqual([
      { actor: ADMIN_KEY, subject: GUEST_KEY, revokedSessions: 1 },
    ]);
  });

  it("ré-invitation d'un invité révoqué → active, audit guest.reactivated", async () => {
    await inviteGuest(GUEST, ctx());
    await revokeGuest(GUEST_KEY, ctx());

    expect(await inviteGuest(GUEST, ctx())).toEqual({ ok: true });

    expect((await guestDoc(GUEST_KEY))?.status).toBe("active");
    expect(await auditOf("guest.reactivated")).toEqual([
      { actor: ADMIN_KEY, subject: GUEST_KEY, revokedSessions: 0 },
    ]);
  });

  it("revokeGuest inconnu → not_found", async () => {
    expect(await revokeGuest(GUEST_KEY, ctx())).toEqual({ ok: false, reason: "not_found" });
    expect(holder.revokeCalls).toBe(0);
  });

  it("deleteGuest : actif → not_inactive ; révoqué → document et code supprimés, audit guest.deleted", async () => {
    await inviteGuest(GUEST, ctx());
    expect(await deleteGuest(GUEST_KEY, ctx())).toEqual({ ok: false, reason: "not_inactive" });

    await revokeGuest(GUEST_KEY, ctx());
    await db().collection(COLLECTIONS.otp).doc(GUEST_KEY).set({ codeHash: "x", attempts: 0 });

    expect(await deleteGuest(GUEST_KEY, ctx())).toEqual({ ok: true });
    expect(await guestDoc(GUEST_KEY)).toBeUndefined();
    expect((await db().collection(COLLECTIONS.otp).doc(GUEST_KEY).get()).exists).toBe(false);
    expect(await auditOf("guest.deleted")).toEqual([
      { actor: ADMIN_KEY, subject: GUEST_KEY, revokedSessions: 0 },
    ]);
    expect(await deleteGuest(GUEST_KEY, ctx())).toEqual({ ok: false, reason: "not_found" });
  });
});

describe("listAccess", () => {
  it("membres et invités, sessions actives et dernière activité ; aucune troncature", async () => {
    await seedMember(MEMBER, "viewer");
    await inviteGuest(GUEST, ctx());
    await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);
    await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, at(1));
    await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, at(-40)); // expirée

    const list = await listAccess(at(2));

    expect(list.truncated).toEqual({ members: false, guests: false, sessions: false });
    expect(list.members.map((entry) => entry.email)).toEqual([ADMIN, MEMBER]);
    expect(list.members.find((entry) => entry.subjectKey === MEMBER_KEY)).toEqual({
      subjectKey: MEMBER_KEY,
      email: MEMBER,
      role: "viewer",
      active: true,
      activeSessions: 2,
      lastSeenAt: at(1),
    });
    expect(list.guests).toEqual([
      {
        subjectKey: GUEST_KEY,
        email: GUEST,
        status: "active",
        activeSessions: 0,
        lastSeenAt: null,
      },
    ]);
  });

  it("document de session mal formé → ignoré dans le décompte", async () => {
    await db()
      .collection(COLLECTIONS.sessions)
      .doc(sha256Hex("mal-forme"))
      .set({ subjectKey: ADMIN_KEY });

    const list = await listAccess(T0);

    expect(list.members.find((entry) => entry.subjectKey === ADMIN_KEY)?.activeSessions).toBe(0);
  });

  it(`plus de ${LIST_LIMIT} membres → liste bornée ET troncature signalée (jamais silencieuse)`, async () => {
    expect(LIST_LIMIT).toBe(500);
    const batch = db().batch();
    for (let i = 0; i < LIST_LIMIT; i += 1) {
      const email = `membre.${String(i).padStart(3, "0")}@medere.fr`;
      batch.set(db().collection(COLLECTIONS.members).doc(key(email)), {
        email,
        role: "viewer",
        active: true,
      });
    }
    await batch.commit();

    const list = await listAccess(T0);

    expect(list.members).toHaveLength(LIST_LIMIT);
    expect(list.truncated.members).toBe(true);
    expect(list.truncated.guests).toBe(false);
  });

  it(`plus de ${LIST_LIMIT} sessions → troncature des sessions signalée`, async () => {
    const batch = db().batch();
    // Un lot Firestore est limité à 500 écritures : 500 ici, la 501e par createSession.
    for (let i = 0; i < LIST_LIMIT; i += 1) {
      batch.set(
        db()
          .collection(COLLECTIONS.sessions)
          .doc(sha256Hex(`session-${i}`)),
        {
          subjectType: "member",
          subjectKey: ADMIN_KEY,
          createdAt: T0,
          lastSeenAt: T0,
          expiresAt: at(30),
        },
      );
    }
    await batch.commit();
    await createSession({ subjectType: "member", subjectKey: ADMIN_KEY }, T0);

    expect((await listAccess(T0)).truncated.sessions).toBe(true);
  });
});

describe("invariant : tout passage à l'état actif purge les sessions antérieures", () => {
  it("membre inactif avec une session restante → réactivation → session refusée, 0 session", async () => {
    await seedMember(MEMBER, "editor", false);
    const { token } = await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);

    expect(await setMemberActive(MEMBER_KEY, true, ctx())).toEqual({ ok: true });

    expect(await resolveIdentity(token, at(1))).toEqual({ ok: false, reason: "no_session" });
    expect(await sessionsOf(MEMBER_KEY)).toBe(0);
    expect(await auditOf("member.reactivated")).toEqual([
      { actor: ADMIN_KEY, subject: MEMBER_KEY, revokedSessions: 1 },
    ]);
  });

  it("invité révoqué avec une session restante → ré-invitation (adresse) → session refusée", async () => {
    await inviteGuest(GUEST, ctx());
    await revokeGuest(GUEST_KEY, ctx());
    const { token } = await createSession({ subjectType: "guest", subjectKey: GUEST_KEY }, T0);

    expect(await inviteGuest(GUEST, ctx())).toEqual({ ok: true });

    expect(await resolveIdentity(token, at(1))).toEqual({ ok: false, reason: "no_session" });
    expect(await sessionsOf(GUEST_KEY)).toBe(0);
  });

  it("invité révoqué avec une session restante → reinviteGuest (empreinte) → session refusée", async () => {
    await inviteGuest(GUEST, ctx());
    await revokeGuest(GUEST_KEY, ctx());
    const { token } = await createSession({ subjectType: "guest", subjectKey: GUEST_KEY }, T0);

    expect(await reinviteGuest(GUEST_KEY, ctx())).toEqual({ ok: true });

    expect((await guestDoc(GUEST_KEY))?.status).toBe("active");
    expect(await resolveIdentity(token, at(1))).toEqual({ ok: false, reason: "no_session" });
    expect(await sessionsOf(GUEST_KEY)).toBe(0);
    expect(await auditOf("guest.reactivated")).toEqual([
      { actor: ADMIN_KEY, subject: GUEST_KEY, revokedSessions: 1 },
    ]);
  });

  it("membre supprimé puis ré-ajouté (même empreinte) → session restante refusée", async () => {
    await seedMember(MEMBER, "viewer", false);
    await deleteMember(MEMBER_KEY, ctx());
    const { token } = await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);

    expect(await addMember(MEMBER, "viewer", ctx())).toEqual({ ok: true });

    expect(await resolveIdentity(token, at(1))).toEqual({ ok: false, reason: "no_session" });
    expect(await sessionsOf(MEMBER_KEY)).toBe(0);
  });

  it("invité supprimé puis ré-invité → session restante refusée", async () => {
    await inviteGuest(GUEST, ctx());
    await revokeGuest(GUEST_KEY, ctx());
    await deleteGuest(GUEST_KEY, ctx());
    const { token } = await createSession({ subjectType: "guest", subjectKey: GUEST_KEY }, T0);

    expect(await inviteGuest(GUEST, ctx())).toEqual({ ok: true });

    expect(await resolveIdentity(token, at(1))).toEqual({ ok: false, reason: "no_session" });
  });
});

describe("reinviteGuest (par empreinte)", () => {
  it("empreinte d'un membre actif → not_found, aucune purge, jeton toujours valide", async () => {
    await seedMember(MEMBER, "viewer");
    const { token } = await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);

    expect(await reinviteGuest(MEMBER_KEY, ctx())).toEqual({ ok: false, reason: "not_found" });

    expect(holder.revokeCalls).toBe(0);
    expect((await resolveIdentity(token, at(1))).ok).toBe(true);
  });

  it("course entre deux admins : ré-invité pendant la purge préalable → exists, admin.refused { revokedSessions: 1 }", async () => {
    await inviteGuest(GUEST, ctx());
    await revokeGuest(GUEST_KEY, ctx());
    holder.beforeRevoke = async () => {
      await db().collection(COLLECTIONS.guests).doc(GUEST_KEY).update({ status: "active" });
      await createSession({ subjectType: "guest", subjectKey: GUEST_KEY }, T0);
    };

    expect(await reinviteGuest(GUEST_KEY, ctx())).toEqual({ ok: false, reason: "exists" });

    expect(await auditOf("admin.refused")).toEqual([
      {
        actor: ADMIN_KEY,
        subject: GUEST_KEY,
        action: "reinvite_guest",
        reason: "exists",
        revokedSessions: 1,
      },
    ]);
  });

  it("inconnu → not_found ; déjà actif → exists", async () => {
    expect(await reinviteGuest(GUEST_KEY, ctx())).toEqual({ ok: false, reason: "not_found" });
    expect(holder.revokeCalls).toBe(0);
    await inviteGuest(GUEST, ctx());
    expect(await reinviteGuest(GUEST_KEY, ctx())).toEqual({ ok: false, reason: "exists" });
    // Ordre des documents d’audit non garanti (identifiants aléatoires) : comparaison sans ordre.
    const refused = await auditOf("admin.refused");
    expect(refused).toHaveLength(2);
    expect(refused).toEqual(
      expect.arrayContaining([
        { actor: ADMIN_KEY, subject: GUEST_KEY, action: "reinvite_guest", reason: "not_found" },
        { actor: ADMIN_KEY, subject: GUEST_KEY, action: "reinvite_guest", reason: "exists" },
      ]),
    );
  });
});

describe("suppression : sessions révoquées AVANT le document", () => {
  it("membre : révocation en échec → document conservé, erreur relancée, aucun member.deleted", async () => {
    await seedMember(MEMBER, "viewer", false);
    holder.failRevocation = true;

    await expect(deleteMember(MEMBER_KEY, ctx())).rejects.toThrow("révocation incomplète");

    expect(await memberDoc(MEMBER_KEY)).toBeDefined();
    expect(await auditOf("member.deleted")).toEqual([]);
  });

  it("invité : révocation en échec → document et code conservés, erreur relancée", async () => {
    await inviteGuest(GUEST, ctx());
    await revokeGuest(GUEST_KEY, ctx());
    await db().collection(COLLECTIONS.otp).doc(GUEST_KEY).set({ codeHash: "x", attempts: 0 });
    holder.failRevocation = true;

    await expect(deleteGuest(GUEST_KEY, ctx())).rejects.toThrow("révocation incomplète");

    expect(await guestDoc(GUEST_KEY)).toBeDefined();
    expect((await db().collection(COLLECTIONS.otp).doc(GUEST_KEY).get()).exists).toBe(true);
  });

  it("membre réactivé pendant la suppression → not_inactive, document conservé", async () => {
    await seedMember(MEMBER, "viewer", false);
    holder.beforeRevoke = async () => {
      await db().collection(COLLECTIONS.members).doc(MEMBER_KEY).update({ active: true });
    };

    expect(await deleteMember(MEMBER_KEY, ctx())).toEqual({ ok: false, reason: "not_inactive" });
    expect((await memberDoc(MEMBER_KEY))?.active).toBe(true);
  });

  it("invité ré-invité pendant la suppression → not_inactive, document conservé", async () => {
    await inviteGuest(GUEST, ctx());
    await revokeGuest(GUEST_KEY, ctx());
    holder.beforeRevoke = async () => {
      await db().collection(COLLECTIONS.guests).doc(GUEST_KEY).update({ status: "active" });
    };

    expect(await deleteGuest(GUEST_KEY, ctx())).toEqual({ ok: false, reason: "not_inactive" });
    expect((await guestDoc(GUEST_KEY))?.status).toBe("active");
  });
});

describe("suppression : erreur Firestore", () => {
  it("erreur autre qu’une précondition → propagée (jamais prise pour not_inactive)", async () => {
    await seedMember(MEMBER, "viewer", false);
    vi.spyOn(DocumentReference.prototype, "delete").mockRejectedValueOnce(new Error("panne"));

    await expect(deleteMember(MEMBER_KEY, ctx())).rejects.toThrow("panne");
  });
});

describe("traçabilité : révocation en échec → événement écrit avec revocationFailed, erreur relancée", () => {
  const failure = { actor: ADMIN_KEY, revocationFailed: true };

  it("désactivation d'un membre", async () => {
    await seedMember(MEMBER, "viewer");
    holder.failRevocation = true;

    await expect(setMemberActive(MEMBER_KEY, false, ctx())).rejects.toThrow();

    expect((await memberDoc(MEMBER_KEY))?.active).toBe(false);
    expect(await auditOf("member.deactivated")).toEqual([{ ...failure, subject: MEMBER_KEY }]);
  });

  const notApplied = { ...failure, applied: false };

  it("réactivation : purge préalable en échec → rien d'activé ; nouvelle tentative → ancien jeton refusé", async () => {
    await seedMember(MEMBER, "viewer", false);
    const { token } = await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);
    holder.failRevocation = true;

    await expect(setMemberActive(MEMBER_KEY, true, ctx())).rejects.toThrow();

    expect((await memberDoc(MEMBER_KEY))?.active).toBe(false);
    expect(await auditOf("member.reactivated")).toEqual([{ ...notApplied, subject: MEMBER_KEY }]);

    holder.failRevocation = false;
    expect(await setMemberActive(MEMBER_KEY, true, ctx())).toEqual({ ok: true });
    expect(await resolveIdentity(token, at(1))).toEqual({ ok: false, reason: "no_session" });
  });

  it("ajout : purge préalable en échec → aucun document ; nouvelle tentative → ancien jeton refusé", async () => {
    const { token } = await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);
    holder.failRevocation = true;

    await expect(addMember(MEMBER, "viewer", ctx())).rejects.toThrow();

    expect(await memberDoc(MEMBER_KEY)).toBeUndefined();
    expect(await auditOf("member.added")).toEqual([
      { ...notApplied, subject: MEMBER_KEY, role: "viewer" },
    ]);

    holder.failRevocation = false;
    expect(await addMember(MEMBER, "viewer", ctx())).toEqual({ ok: true });
    expect(await resolveIdentity(token, at(1))).toEqual({ ok: false, reason: "no_session" });
  });

  it("ajout d'une adresse déjà active : aucune purge (les sessions du membre existant restent)", async () => {
    await seedMember(MEMBER, "viewer");
    const { token } = await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);

    expect(await addMember(MEMBER, "editor", ctx())).toEqual({ ok: false, reason: "exists" });

    expect((await resolveIdentity(token, at(1))).ok).toBe(true);
  });

  it("purge préalable réussie, purge finale en échec → ancien jeton refusé quand même", async () => {
    await seedMember(MEMBER, "viewer", false);
    const { token } = await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);
    holder.failFromCall = 2;

    await expect(setMemberActive(MEMBER_KEY, true, ctx())).rejects.toThrow();

    expect((await memberDoc(MEMBER_KEY))?.active).toBe(true);
    expect(await auditOf("member.reactivated")).toEqual([{ ...failure, subject: MEMBER_KEY }]);
    holder.failFromCall = undefined;
    expect(await resolveIdentity(token, at(1))).toEqual({ ok: false, reason: "no_session" });
  });

  it("réactivation d'un membre inconnu → not_found, aucune purge", async () => {
    expect(await setMemberActive(MEMBER_KEY, true, ctx())).toEqual({
      ok: false,
      reason: "not_found",
    });
    expect(holder.revokeCalls).toBe(0);
  });

  it("révocation d'un invité (code en cours non supprimé)", async () => {
    await inviteGuest(GUEST, ctx());
    holder.failRevocation = true;

    await expect(revokeGuest(GUEST_KEY, ctx())).rejects.toThrow();

    expect((await guestDoc(GUEST_KEY))?.status).toBe("revoked");
    expect(await auditOf("guest.revoked")).toEqual([{ ...failure, subject: GUEST_KEY }]);
  });

  it("réinvitation : purge préalable en échec → statut reste revoked ; nouvelle tentative → ancien jeton refusé", async () => {
    await inviteGuest(GUEST, ctx());
    await revokeGuest(GUEST_KEY, ctx());
    const { token } = await createSession({ subjectType: "guest", subjectKey: GUEST_KEY }, T0);
    holder.failRevocation = true;

    await expect(reinviteGuest(GUEST_KEY, ctx())).rejects.toThrow();

    expect((await guestDoc(GUEST_KEY))?.status).toBe("revoked");
    expect(await auditOf("guest.reactivated")).toEqual([{ ...notApplied, subject: GUEST_KEY }]);

    holder.failRevocation = false;
    expect(await reinviteGuest(GUEST_KEY, ctx())).toEqual({ ok: true });
    expect(await resolveIdentity(token, at(1))).toEqual({ ok: false, reason: "no_session" });
  });

  it("invitation (adresse) : purge préalable en échec → aucun document, puis révoqué → reste revoked", async () => {
    holder.failRevocation = true;
    await expect(inviteGuest(GUEST, ctx())).rejects.toThrow();
    expect(await guestDoc(GUEST_KEY)).toBeUndefined();
    expect(await auditOf("guest.added")).toEqual([{ ...notApplied, subject: GUEST_KEY }]);

    holder.failRevocation = false;
    await inviteGuest(GUEST, ctx());
    await revokeGuest(GUEST_KEY, ctx());
    holder.failRevocation = true;
    await expect(inviteGuest(GUEST, ctx())).rejects.toThrow();
    expect((await guestDoc(GUEST_KEY))?.status).toBe("revoked");
  });

  it("invitation d'un invité déjà actif : aucune purge (exists)", async () => {
    await inviteGuest(GUEST, ctx());
    const { token } = await createSession({ subjectType: "guest", subjectKey: GUEST_KEY }, T0);

    expect(await inviteGuest(GUEST, ctx())).toEqual({ ok: false, reason: "exists" });
    expect(await reinviteGuest(GUEST_KEY, ctx())).toEqual({ ok: false, reason: "exists" });

    expect((await resolveIdentity(token, at(1))).ok).toBe(true);
  });

  it("révocation d'un invité : sessions fermées mais nettoyage du code en échec → otpCleanupFailed, jamais revocationFailed", async () => {
    await inviteGuest(GUEST, ctx());
    await createSession({ subjectType: "guest", subjectKey: GUEST_KEY }, T0);
    vi.spyOn(DocumentReference.prototype, "delete").mockRejectedValueOnce(new Error("panne"));

    await expect(revokeGuest(GUEST_KEY, ctx())).rejects.toThrow("panne");

    expect(await sessionsOf(GUEST_KEY)).toBe(0);
    expect(await auditOf("guest.revoked")).toEqual([
      { actor: ADMIN_KEY, subject: GUEST_KEY, revokedSessions: 1, otpCleanupFailed: true },
    ]);
  });

  it("suppression d'un invité : document supprimé, nettoyage du code en échec → guest.deleted quand même", async () => {
    await inviteGuest(GUEST, ctx());
    await revokeGuest(GUEST_KEY, ctx());
    const realDelete = DocumentReference.prototype.delete;
    vi.spyOn(DocumentReference.prototype, "delete")
      .mockImplementationOnce(function (this: DocumentReference, ...args) {
        return realDelete.apply(this, args);
      })
      .mockRejectedValueOnce(new Error("panne"));

    await expect(deleteGuest(GUEST_KEY, ctx())).rejects.toThrow("panne");

    expect(await guestDoc(GUEST_KEY)).toBeUndefined();
    expect(await auditOf("guest.deleted")).toEqual([
      { actor: ADMIN_KEY, subject: GUEST_KEY, revokedSessions: 0 },
    ]);
  });

  it("fermeture des sessions ; aucune adresse dans le journal", async () => {
    await seedMember(MEMBER, "viewer");
    holder.failRevocation = true;

    await expect(revokeSubjectSessions("member", MEMBER_KEY, ctx())).rejects.toThrow();

    expect(await auditOf("sessions.revoked")).toEqual([{ ...failure, subject: MEMBER_KEY }]);
    expect(JSON.stringify(await auditEntries())).not.toContain("@");
  });
});

describe("journal", () => {
  it("parcours complet : aucune adresse ni @ dans l'audit", async () => {
    await addMember(MEMBER, "viewer", ctx());
    await setMemberRole(MEMBER_KEY, "editor", ctx());
    await setMemberActive(MEMBER_KEY, false, ctx());
    await deleteMember(MEMBER_KEY, ctx());
    await inviteGuest(GUEST, ctx());
    await revokeGuest(GUEST_KEY, ctx());
    await deleteGuest(GUEST_KEY, ctx());
    await addMember("prenom.nom@example.invalid", "viewer", ctx());

    const raw = JSON.stringify(await auditEntries());
    expect(raw).not.toContain("@");
    expect(raw).not.toContain("membre.test");
    expect(raw).not.toContain("invite.test");
  });
});
