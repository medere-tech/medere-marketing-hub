import {
  BulkWriter,
  DocumentReference,
  type Firestore,
  Query,
  Timestamp,
} from "firebase-admin/firestore";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createSession,
  getSession,
  GUEST_SESSION_MS,
  revokeAllForSubject,
  revokeSession,
  SESSION_ABSOLUTE_MS,
  TEAM_REFRESH_AFTER_MS,
  TEAM_SESSION_MS,
} from "@/lib/auth/session";
import { COLLECTIONS } from "@/lib/firestore/collections";
import { sha256Hex } from "@/lib/security/crypto";

import {
  assertEmulatorTarget,
  createEmulatorDb,
  EMULATOR_PROJECT_ID,
} from "../../helpers/emulator-db";

// getDb() est remplacé par la base de l'émulateur : aucune lecture de .env.local,
// aucun identifiant, aucun accès possible au vrai projet.
const holder = vi.hoisted(() => ({ db: undefined as Firestore | undefined }));
const getDbMock = vi.hoisted(() =>
  vi.fn(() => {
    if (!holder.db) throw new Error("base d'émulateur non initialisée");
    return holder.db;
  }),
);
vi.mock("@/lib/firestore/admin", () => ({ getDb: getDbMock }));

const SECOND_MS = 1000;
const DAY_MS = 24 * 60 * 60 * SECOND_MS;
const T0 = new Date("2026-01-05T08:00:00.000Z");
const at = (days: number, extraMs = 0) => new Date(T0.getTime() + days * DAY_MS + extraMs);

// Clés de sujet fictives : empreintes de libellés de test, aucune donnée réelle.
const MEMBER_KEY = sha256Hex("sujet-test-membre");
const GUEST_KEY = sha256Hex("sujet-test-invite");
const OTHER_KEY = sha256Hex("sujet-test-autre");

let close: () => Promise<void>;

function sessionsCollection() {
  if (!holder.db) throw new Error("base d'émulateur non initialisée");
  return holder.db.collection(COLLECTIONS.sessions);
}

async function storedSession(token: string) {
  return sessionsCollection().doc(sha256Hex(token)).get();
}

beforeAll(() => {
  const emulator = createEmulatorDb();
  holder.db = emulator.db;
  close = emulator.close;
});

beforeEach(async () => {
  await holder.db?.recursiveDelete(sessionsCollection());
  getDbMock.mockClear();
});

afterEach(() => {
  vi.restoreAllMocks();
});

afterAll(async () => {
  await close();
});

describe("garde-fou de la fabrique de test", () => {
  it("refuse sans FIRESTORE_EMULATOR_HOST", () => {
    expect(() => assertEmulatorTarget({}, EMULATOR_PROJECT_ID)).toThrow(/FIRESTORE_EMULATOR_HOST/);
  });

  it("refuse un projet qui n'est pas demo-*", () => {
    expect(() =>
      assertEmulatorTarget({ FIRESTORE_EMULATOR_HOST: "127.0.0.1:8181" }, "projet-reel"),
    ).toThrow(/demo-/);
  });

  it("refuse avant toute connexion (createEmulatorDb)", () => {
    expect(() => createEmulatorDb({}, EMULATOR_PROJECT_ID)).toThrow(/FIRESTORE_EMULATOR_HOST/);
  });

  it("tourne bien sur l'émulateur, projet de démonstration", () => {
    expect(process.env.FIRESTORE_EMULATOR_HOST).toBeTruthy();
    expect(EMULATOR_PROJECT_ID.startsWith("demo-")).toBe(true);
  });
});

describe("durées", () => {
  it("équipe 30 j, invité 90 j, rafraîchissement après 24 h", () => {
    expect(TEAM_SESSION_MS).toBe(30 * DAY_MS);
    expect(GUEST_SESSION_MS).toBe(90 * DAY_MS);
    expect(TEAM_REFRESH_AFTER_MS).toBe(DAY_MS);
    expect(SESSION_ABSOLUTE_MS).toBe(90 * DAY_MS);
  });
});

describe("createSession", () => {
  it("ID du document = sha256 du jeton ; le jeton n'apparaît dans aucun champ", async () => {
    const { token, expiresAt } = await createSession(
      { subjectType: "member", subjectKey: MEMBER_KEY },
      T0,
    );

    const snapshot = await storedSession(token);
    expect(snapshot.exists).toBe(true);
    expect(snapshot.id).toBe(sha256Hex(token));
    const data = snapshot.data();
    expect(JSON.stringify(data)).not.toContain(token);
    expect(data).toEqual({
      subjectType: "member",
      subjectKey: MEMBER_KEY,
      createdAt: Timestamp.fromDate(T0),
      lastSeenAt: Timestamp.fromDate(T0),
      expiresAt: Timestamp.fromDate(at(30)),
    });
    expect(data).not.toHaveProperty("role");
    expect(expiresAt).toEqual(at(30));
  });

  it("membre : échéance absolue rendue = création + 90 j (pour le Max-Age du cookie)", async () => {
    const created = await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);

    expect(created.absoluteExpiresAt).toEqual(at(90));
  });

  it("invité : échéance absolue = expiration = création + 90 j", async () => {
    const created = await createSession({ subjectType: "guest", subjectKey: GUEST_KEY }, T0);

    expect(created.absoluteExpiresAt).toEqual(at(90));
    expect(created.expiresAt).toEqual(at(90));
  });

  it("jeton au format de generateToken (43 caractères base64url)", async () => {
    const { token } = await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);

    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
  });

  it("invité : expiration à J+90", async () => {
    const { expiresAt } = await createSession({ subjectType: "guest", subjectKey: GUEST_KEY }, T0);

    expect(expiresAt).toEqual(at(90));
  });

  it("subjectKey qui n'est pas une empreinte → refus, rien d'écrit", async () => {
    await expect(
      createSession({ subjectType: "guest", subjectKey: "pas-une-empreinte" }, T0),
    ).rejects.toThrow(/subjectKey/);

    expect((await sessionsCollection().get()).size).toBe(0);
  });
});

describe("getSession", () => {
  it("jeton absent ou mal formé (« abc ») → null sans lecture", async () => {
    expect(await getSession(undefined, T0)).toBeNull();
    expect(await getSession("abc", T0)).toBeNull();
    expect(getDbMock).not.toHaveBeenCalled();
  });

  it("jeton bien formé mais inconnu → null", async () => {
    expect(await getSession("A".repeat(43), T0)).toBeNull();
  });

  it("renvoie la session (tokenHash déduit de l'ID, aucun rôle)", async () => {
    const { token } = await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);

    expect(await getSession(token, at(0, 60 * SECOND_MS))).toEqual({
      tokenHash: sha256Hex(token),
      subjectType: "member",
      subjectKey: MEMBER_KEY,
      createdAt: T0,
      lastSeenAt: T0,
      expiresAt: at(30),
      absoluteExpiresAt: at(90),
    });
  });

  it("invité à J+90 − 1 s : valide", async () => {
    const { token } = await createSession({ subjectType: "guest", subjectKey: GUEST_KEY }, T0);

    const session = await getSession(token, at(90, -SECOND_MS));

    expect(session?.subjectKey).toBe(GUEST_KEY);
  });

  it("invité à J+90 : expiré et supprimé", async () => {
    const { token } = await createSession({ subjectType: "guest", subjectKey: GUEST_KEY }, T0);

    expect(await getSession(token, at(90))).toBeNull();
    expect((await storedSession(token)).exists).toBe(false);
  });

  it("membre vu à J+29 : prolongé à J+59, lastSeenAt = maintenant, persisté", async () => {
    const { token } = await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);

    const session = await getSession(token, at(29));

    expect(session?.expiresAt).toEqual(at(59));
    expect(session?.lastSeenAt).toEqual(at(29));
    const data = (await storedSession(token)).data();
    expect(data?.expiresAt).toEqual(Timestamp.fromDate(at(59)));
    expect(data?.lastSeenAt).toEqual(Timestamp.fromDate(at(29)));
  });

  it("membre vu il y a exactement 24 h : aucune écriture", async () => {
    const { token } = await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);

    const session = await getSession(token, at(1));

    expect(session?.expiresAt).toEqual(at(30));
    expect(session?.lastSeenAt).toEqual(T0);
    expect((await storedSession(token)).data()?.lastSeenAt).toEqual(Timestamp.fromDate(T0));
  });

  it("membre inactif 30 jours : expiré et supprimé", async () => {
    const { token } = await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);

    expect(await getSession(token, at(30))).toBeNull();
    expect((await storedSession(token)).exists).toBe(false);
  });

  it("invité vu à J+89 : jamais prolongé, lastSeenAt mis à jour", async () => {
    const { token } = await createSession({ subjectType: "guest", subjectKey: GUEST_KEY }, T0);

    const session = await getSession(token, at(89));

    expect(session?.expiresAt).toEqual(at(90));
    expect(session?.lastSeenAt).toEqual(at(89));
    const data = (await storedSession(token)).data();
    expect(data?.expiresAt).toEqual(Timestamp.fromDate(at(90)));
    expect(data?.lastSeenAt).toEqual(Timestamp.fromDate(at(89)));
  });

  it("invité vu il y a moins de 24 h : lastSeenAt inchangé", async () => {
    const { token } = await createSession({ subjectType: "guest", subjectKey: GUEST_KEY }, T0);

    const session = await getSession(token, at(0, 23 * 60 * 60 * SECOND_MS));

    expect(session?.lastSeenAt).toEqual(T0);
    expect((await storedSession(token)).data()?.lastSeenAt).toEqual(Timestamp.fromDate(T0));
  });

  it("document mal formé → null", async () => {
    const token = "B".repeat(43);
    await sessionsCollection()
      .doc(sha256Hex(token))
      .set({ subjectType: "member", subjectKey: MEMBER_KEY });

    expect(await getSession(token, T0)).toBeNull();
  });

  it("session révoquée pendant sa prolongation → null, jamais d'erreur", async () => {
    const { token } = await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);
    const realUpdate = DocumentReference.prototype.update;
    vi.spyOn(DocumentReference.prototype, "update").mockImplementationOnce(async function (
      this: DocumentReference,
      ...args: Parameters<DocumentReference["update"]>
    ) {
      await this.delete(); // révocation concurrente, juste avant l'écriture
      return realUpdate.apply(this, args);
    });

    expect(await getSession(token, at(29))).toBeNull();
    expect((await storedSession(token)).exists).toBe(false);
  });

  it("autre erreur d'écriture → propagée", async () => {
    const { token } = await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);
    vi.spyOn(DocumentReference.prototype, "update").mockRejectedValueOnce(
      new Error("panne simulée"),
    );

    await expect(getSession(token, at(29))).rejects.toThrow("panne simulée");
  });
});

describe("getSession : plafond absolu de 90 jours (équipe)", () => {
  async function activeMember() {
    const { token } = await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);
    // Activité quotidienne : la session glissante est prolongée chaque jour.
    for (let day = 1; day <= 80; day += 1) await getSession(token, at(day, SECOND_MS));
    return token;
  }

  it("membre actif tous les jours : prolongation plafonnée à J+90", async () => {
    const token = await activeMember();

    const session = await getSession(token, at(89));

    expect(session?.expiresAt).toEqual(at(90));
    expect(session?.absoluteExpiresAt).toEqual(at(90));
    expect((await storedSession(token)).data()?.expiresAt).toEqual(Timestamp.fromDate(at(90)));
  });

  it("membre actif tous les jours : refusé et supprimé à J+90, sans exception", async () => {
    const token = await activeMember();
    await getSession(token, at(89));

    expect(await getSession(token, at(90))).toBeNull();
    expect((await storedSession(token)).exists).toBe(false);
  });

  it("session dont expiresAt dépasse le plafond (donnée ancienne ou altérée) → refusée à J+90", async () => {
    const { token } = await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);
    await sessionsCollection()
      .doc(sha256Hex(token))
      .update({ expiresAt: at(120), lastSeenAt: at(89) });

    expect(await getSession(token, at(90, SECOND_MS))).toBeNull();
    expect((await storedSession(token)).exists).toBe(false);
  });

  it("invité inchangé : J+90 absolus, jamais prolongé, absoluteExpiresAt = J+90", async () => {
    const { token } = await createSession({ subjectType: "guest", subjectKey: GUEST_KEY }, T0);

    const session = await getSession(token, at(60));

    expect(session?.expiresAt).toEqual(at(90));
    expect(session?.absoluteExpiresAt).toEqual(at(90));
    expect(await getSession(token, at(90))).toBeNull();
  });
});

describe("revokeSession", () => {
  it("supprime la session", async () => {
    const { token } = await createSession({ subjectType: "guest", subjectKey: GUEST_KEY }, T0);

    await revokeSession(sha256Hex(token));

    expect((await storedSession(token)).exists).toBe(false);
    expect(await getSession(token, at(1))).toBeNull();
  });

  it("empreinte mal formée → aucune opération", async () => {
    await expect(revokeSession("x/y")).resolves.toBeUndefined();
    expect(getDbMock).not.toHaveBeenCalled();
  });
});

describe("revokeAllForSubject", () => {
  it("supprime toutes les sessions du sujet et rend leur nombre", async () => {
    const tokens = await Promise.all(
      [0, 1, 2].map(() => createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0)),
    );
    const other = await createSession({ subjectType: "member", subjectKey: OTHER_KEY }, T0);

    expect(await revokeAllForSubject(MEMBER_KEY)).toBe(3);

    for (const { token } of tokens) {
      expect((await storedSession(token)).exists).toBe(false);
    }
    expect((await storedSession(other.token)).exists).toBe(true);
  });

  it("sujet sans session → 0", async () => {
    expect(await revokeAllForSubject(GUEST_KEY)).toBe(0);
  });

  it("clé mal formée → 0 sans lecture", async () => {
    expect(await revokeAllForSubject("pas-une-empreinte")).toBe(0);
    expect(getDbMock).not.toHaveBeenCalled();
  });

  it("suppression en échec → erreur générique « révocation incomplète », aucun rejet non géré", async () => {
    await createSession({ subjectType: "member", subjectKey: MEMBER_KEY }, T0);
    const unhandled: unknown[] = [];
    const onUnhandled = (reason: unknown) => unhandled.push(reason);
    process.on("unhandledRejection", onUnhandled);
    const realDelete = BulkWriter.prototype.delete;
    vi.spyOn(BulkWriter.prototype, "delete").mockImplementation(function (
      this: BulkWriter,
      ...args: Parameters<BulkWriter["delete"]>
    ) {
      // L'écriture part réellement, mais son résultat est un échec définitif.
      return realDelete.apply(this, args).then(() => {
        throw new Error("panne simulée");
      });
    });

    try {
      await expect(revokeAllForSubject(MEMBER_KEY)).rejects.toThrow(/^révocation incomplète$/);
      await new Promise((resolve) => setTimeout(resolve, 50));
      expect(unhandled).toEqual([]);
    } finally {
      process.off("unhandledRejection", onUnhandled);
    }
  });

  it("pagination par lots de 500 : 501 sessions → 501, plus aucun document", async () => {
    const firstBatch = sessionsCollection().firestore.batch();
    const secondBatch = sessionsCollection().firestore.batch();
    // Création directe en deux lots (limite de 500 écritures par lot).
    for (let i = 0; i < 501; i += 1) {
      const target = i < 400 ? firstBatch : secondBatch;
      target.set(sessionsCollection().doc(sha256Hex(`session-test-${i}`)), {
        subjectType: "member",
        subjectKey: MEMBER_KEY,
        createdAt: T0,
        lastSeenAt: T0,
        expiresAt: at(30),
      });
    }
    await firstBatch.commit();
    await secondBatch.commit();
    const limitSpy = vi.spyOn(Query.prototype, "limit");

    expect(await revokeAllForSubject(MEMBER_KEY)).toBe(501);

    expect(limitSpy).toHaveBeenCalledWith(500);
    expect((await sessionsCollection().get()).size).toBe(0);
  });
});
