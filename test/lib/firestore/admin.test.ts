import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  initializeApp: vi.fn(),
  getApps: vi.fn(),
  cert: vi.fn(),
  getFirestore: vi.fn(),
  getEnv: vi.fn(),
}));

vi.mock("firebase-admin/app", () => ({
  initializeApp: mocks.initializeApp,
  getApps: mocks.getApps,
  cert: mocks.cert,
}));
vi.mock("firebase-admin/firestore", () => ({ getFirestore: mocks.getFirestore }));
vi.mock("@/lib/security/env", () => ({ getEnv: mocks.getEnv }));

const ENV = {
  FIREBASE_PROJECT_ID: "demo-medere-marketing-hub",
  FIREBASE_CLIENT_EMAIL: "admin-sdk@demo-medere-marketing-hub.iam.gserviceaccount.com",
  FIREBASE_PRIVATE_KEY: "-----BEGIN PRIVATE KEY-----\nabc\n-----END PRIVATE KEY-----\n",
};

async function freshGetDb() {
  vi.resetModules();
  const mod = await import("@/lib/firestore/admin");
  return mod.getDb;
}

describe("getDb", () => {
  beforeEach(() => {
    mocks.getEnv.mockReturnValue(ENV);
    mocks.cert.mockReturnValue({ kind: "credential" });
    mocks.initializeApp.mockReturnValue({ name: "[DEFAULT]" });
    mocks.getFirestore.mockReturnValue({ kind: "firestore" });
  });

  afterEach(() => {
    vi.clearAllMocks();
  });

  it("initialise l'Admin SDK depuis getEnv() avec un compte de service", async () => {
    mocks.getApps.mockReturnValue([]);
    const getDb = await freshGetDb();

    const db = getDb();

    expect(mocks.cert).toHaveBeenCalledWith({
      projectId: ENV.FIREBASE_PROJECT_ID,
      clientEmail: ENV.FIREBASE_CLIENT_EMAIL,
      privateKey: ENV.FIREBASE_PRIVATE_KEY,
    });
    expect(mocks.initializeApp).toHaveBeenCalledWith({
      credential: { kind: "credential" },
      projectId: ENV.FIREBASE_PROJECT_ID,
    });
    expect(mocks.getFirestore).toHaveBeenCalledWith({ name: "[DEFAULT]" });
    expect(db).toEqual({ kind: "firestore" });
  });

  it("singleton : un seul initializeApp / getFirestore pour plusieurs appels", async () => {
    mocks.getApps.mockReturnValue([]);
    const getDb = await freshGetDb();

    const first = getDb();
    const second = getDb();

    expect(second).toBe(first);
    expect(mocks.initializeApp).toHaveBeenCalledTimes(1);
    expect(mocks.getFirestore).toHaveBeenCalledTimes(1);
  });

  it("réutilise l'application existante (rechargement à chaud) sans réinitialiser", async () => {
    const existing = { name: "[DEFAULT]", existing: true };
    mocks.getApps.mockReturnValue([existing]);
    const getDb = await freshGetDb();

    getDb();

    expect(mocks.initializeApp).not.toHaveBeenCalled();
    expect(mocks.getEnv).not.toHaveBeenCalled();
    expect(mocks.getFirestore).toHaveBeenCalledWith(existing);
  });

  it("ne réutilise jamais une application nommée : initialise l'application par défaut", async () => {
    mocks.getApps.mockReturnValue([{ name: "autre" }]);
    const getDb = await freshGetDb();

    getDb();

    expect(mocks.getEnv).toHaveBeenCalledTimes(1);
    expect(mocks.initializeApp).toHaveBeenCalledTimes(1);
    expect(mocks.getFirestore).toHaveBeenCalledWith({ name: "[DEFAULT]" });
  });
});
