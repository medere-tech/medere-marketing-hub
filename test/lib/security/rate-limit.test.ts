import { describe, expect, it, vi } from "vitest";

import {
  checkLimit,
  clientIp,
  keepAliveStore,
  type LimitName,
  type LimitStore,
  LIMITS,
} from "@/lib/security/rate-limit";

// Valeurs fictives : poivre de test, adresses en example.invalid, IP des plages
// de documentation (RFC 5737, RFC 3849).
const PEPPER = "p".repeat(32);
const MINUTE = 60 * 1000;
const WINDOW_OTP_EMAIL = 15 * MINUTE;
// Début d'une fenêtre de 15 min (8 h 00 UTC est un multiple de 15 min depuis l'epoch).
const W0 = Date.UTC(2026, 0, 5, 8, 0, 0);
const at = (ms: number) => new Date(W0 + ms);

type MemoryStore = LimitStore & {
  counters: Map<string, number>;
  ttls: Map<string, number>;
  incr: ReturnType<typeof vi.fn<LimitStore["incr"]>>;
  get: ReturnType<typeof vi.fn<LimitStore["get"]>>;
  ping: ReturnType<typeof vi.fn<LimitStore["ping"]>>;
};

/** Store en mémoire : jamais Upstash dans les tests. */
function memoryStore(): MemoryStore {
  const counters = new Map<string, number>();
  const ttls = new Map<string, number>();
  return {
    counters,
    ttls,
    incr: vi.fn(async (key: string, ttlMs: number) => {
      const value = (counters.get(key) ?? 0) + 1;
      counters.set(key, value);
      ttls.set(key, ttlMs);
      return value;
    }),
    get: vi.fn(async (key: string) => counters.get(key) ?? 0),
    ping: vi.fn(async () => undefined),
  };
}

function failingStore(): LimitStore {
  const fail = async (): Promise<never> => {
    throw new Error("Upstash injoignable (simulé)");
  };
  return { incr: fail, get: fail, ping: fail };
}

const EMAIL = "prenom.nom@example.invalid";
const IP = "192.0.2.10";

describe("LIMITS", () => {
  it("valeurs de la spec et comportement en panne", () => {
    expect(LIMITS).toEqual({
      otpRequestEmail: { max: 3, windowMs: 15 * MINUTE, onStoreError: "deny" },
      otpRequestIp: { max: 10, windowMs: 60 * MINUTE, onStoreError: "deny" },
      otpVerifyIp: { max: 20, windowMs: 60 * MINUTE, onStoreError: "deny" },
      googleLoginIp: { max: 30, windowMs: 60 * MINUTE, onStoreError: "allow" },
      otpRequestEmailDaily: { max: 10, windowMs: 24 * 60 * MINUTE, onStoreError: "deny" },
      otpVerifyEmailDaily: { max: 10, windowMs: 24 * 60 * MINUTE, onStoreError: "deny" },
    });
  });
});

describe("plafonds quotidiens par adresse", () => {
  // Début d'une fenêtre de 24 h (minuit UTC).
  const DAY0 = Date.UTC(2026, 0, 5, 0, 0, 0);
  const TWO_HOURS = 2 * 60 * MINUTE;

  it("otpRequestEmailDaily : 10 demandes sur 24 h acceptées, la 11e refusée alors que otpRequestEmail l'accepte", async () => {
    const deps = { store: memoryStore(), pepper: PEPPER };

    for (let i = 0; i <= 10; i += 1) {
      const now = new Date(DAY0 + i * TWO_HOURS);
      const shortWindow = await checkLimit("otpRequestEmail", EMAIL, now, deps);
      const daily = await checkLimit("otpRequestEmailDaily", EMAIL, now, deps);

      expect(shortWindow.allowed).toBe(true);
      expect(daily.allowed).toBe(i < 10);
    }
  });

  it("otpVerifyEmailDaily : 10 essais sur 24 h acceptés, le 11e refusé alors que otpVerifyIp l'accepte", async () => {
    const deps = { store: memoryStore(), pepper: PEPPER };

    for (let i = 0; i <= 10; i += 1) {
      const now = new Date(DAY0 + i * TWO_HOURS);
      const perIp = await checkLimit("otpVerifyIp", IP, now, deps);
      // Casse variable : même adresse normalisée, même compteur.
      const address = i % 2 === 0 ? EMAIL : EMAIL.toUpperCase();
      const daily = await checkLimit("otpVerifyEmailDaily", address, now, deps);

      expect(perIp.allowed).toBe(true);
      expect(daily.allowed).toBe(i < 10);
    }
  });

  it("otpVerifyEmailDaily : adresse invalide → non appliquée, aucun appel au store", async () => {
    const store = memoryStore();

    expect(
      await checkLimit("otpVerifyEmailDaily", "pas-une-adresse", at(0), { store, pepper: PEPPER }),
    ).toEqual({
      allowed: true,
      retryAfterS: 0,
    });
    expect(store.incr).not.toHaveBeenCalled();
  });
});

describe("checkLimit", () => {
  it("3 demandes autorisées, la 4e refusée avec retryAfterS > 0", async () => {
    const store = memoryStore();
    const deps = { store, pepper: PEPPER };

    for (let i = 0; i < 3; i += 1) {
      expect(await checkLimit("otpRequestEmail", EMAIL, at(14 * MINUTE), deps)).toEqual({
        allowed: true,
        retryAfterS: 0,
      });
    }
    const refused = await checkLimit("otpRequestEmail", EMAIL, at(14 * MINUTE), deps);

    expect(refused.allowed).toBe(false);
    expect(refused.retryAfterS).toBe(60); // fin de la fenêtre courante
  });

  it("compteur courant déjà au-delà du max → refus sans lecture de la fenêtre précédente", async () => {
    const store = memoryStore();
    const deps = { store, pepper: PEPPER };
    for (let i = 0; i < 3; i += 1)
      await checkLimit("otpRequestEmail", EMAIL, at(14 * MINUTE), deps);
    store.get.mockClear();

    const refused = await checkLimit("otpRequestEmail", EMAIL, at(14 * MINUTE), deps);

    expect(refused).toEqual({ allowed: false, retryAfterS: 60 });
    expect(store.incr).toHaveBeenCalledTimes(4);
    expect(store.get).not.toHaveBeenCalled();
  });

  it("clés différentes indépendantes", async () => {
    const deps = { store: memoryStore(), pepper: PEPPER };
    for (let i = 0; i < 3; i += 1) await checkLimit("otpRequestEmail", EMAIL, at(0), deps);

    const other = await checkLimit("otpRequestEmail", "autre@example.invalid", at(0), deps);

    expect(other.allowed).toBe(true);
  });

  it("fenêtre glissante : la fenêtre précédente compte au prorata du temps restant", async () => {
    const deps = { store: memoryStore(), pepper: PEPPER };
    for (let i = 0; i < 3; i += 1)
      await checkLimit("otpRequestEmail", EMAIL, at(14 * MINUTE), deps);

    // 1 min après la bascule : 3 × 14/15 + 1 = 3,8 > 3 → refusé (une fenêtre fixe aurait accepté).
    const justAfter = await checkLimit(
      "otpRequestEmail",
      EMAIL,
      at(WINDOW_OTP_EMAIL + MINUTE),
      deps,
    );
    expect(justAfter.allowed).toBe(false);
    expect(justAfter.retryAfterS).toBe(14 * 60);

    // 10 min après la bascule : 3 × 5/15 + 2 = 3 ≤ 3 → autorisé.
    const later = await checkLimit(
      "otpRequestEmail",
      EMAIL,
      at(WINDOW_OTP_EMAIL + 10 * MINUTE),
      deps,
    );
    expect(later.allowed).toBe(true);
  });

  it("deux fenêtres plus tard : compteurs repartis de zéro", async () => {
    const deps = { store: memoryStore(), pepper: PEPPER };
    for (let i = 0; i < 4; i += 1) await checkLimit("otpRequestEmail", EMAIL, at(0), deps);

    const result = await checkLimit("otpRequestEmail", EMAIL, at(2 * WINDOW_OTP_EMAIL), deps);

    expect(result.allowed).toBe(true);
  });

  it("clé du store = nom:HMAC:fenêtre, jamais l'identifiant en clair ; TTL = 2 × fenêtre", async () => {
    const store = memoryStore();

    await checkLimit("otpRequestEmail", EMAIL, at(0), { store, pepper: PEPPER });
    await checkLimit("otpRequestIp", IP, at(0), { store, pepper: PEPPER });

    const keys = [...store.counters.keys(), ...store.get.mock.calls.map(([key]) => key)];
    expect(keys.length).toBeGreaterThan(0);
    for (const key of keys) {
      expect(key).toMatch(/^[a-zA-Z]+:[0-9a-f]{64}:\d+$/);
      expect(key).not.toContain("prenom");
      expect(key).not.toContain("example");
      expect(key).not.toContain("192.0.2");
    }
    expect([...store.ttls.entries()]).toEqual([
      [expect.stringMatching(/^otpRequestEmail:/), 2 * 15 * MINUTE],
      [expect.stringMatching(/^otpRequestIp:/), 2 * 60 * MINUTE],
    ]);
  });

  it("même valeur, deux limites → deux empreintes différentes (séparation des domaines)", async () => {
    const store = memoryStore();

    await checkLimit("otpRequestIp", IP, at(0), { store, pepper: PEPPER });
    await checkLimit("otpVerifyIp", IP, at(0), { store, pepper: PEPPER });

    const digests = [...store.counters.keys()].map((key) => key.split(":")[1]);
    expect(digests).toHaveLength(2);
    expect(digests[0]).not.toBe(digests[1]);
  });

  it("poivre différent → empreinte différente", async () => {
    const first = memoryStore();
    const second = memoryStore();

    await checkLimit("otpRequestIp", IP, at(0), { store: first, pepper: PEPPER });
    await checkLimit("otpRequestIp", IP, at(0), { store: second, pepper: "q".repeat(32) });

    expect([...first.counters.keys()]).not.toEqual([...second.counters.keys()]);
  });

  it("e-mail normalisé : casse et espaces partagent le même compteur", async () => {
    const deps = { store: memoryStore(), pepper: PEPPER };
    await checkLimit("otpRequestEmail", " Prenom.Nom@EXAMPLE.invalid ", at(0), deps);
    await checkLimit("otpRequestEmail", EMAIL, at(0), deps);
    await checkLimit("otpRequestEmail", "PRENOM.NOM@example.invalid", at(0), deps);

    expect((await checkLimit("otpRequestEmail", EMAIL, at(0), deps)).allowed).toBe(false);
  });

  it("e-mail invalide → limite par e-mail non appliquée, aucun appel au store", async () => {
    const store = memoryStore();

    const result = await checkLimit("otpRequestEmail", "a@b@c", at(0), { store, pepper: PEPPER });

    expect(result).toEqual({ allowed: true, retryAfterS: 0 });
    expect(store.incr).not.toHaveBeenCalled();
    expect(store.get).not.toHaveBeenCalled();
  });

  it.each<[LimitName, boolean]>([
    ["otpRequestEmail", false],
    ["otpRequestIp", false],
    ["otpVerifyIp", false],
    ["googleLoginIp", true],
  ])("store en erreur : %s → allowed %s, degraded", async (name, allowed) => {
    const identifier = name === "otpRequestEmail" ? EMAIL : IP;

    const result = await checkLimit(name, identifier, at(0), {
      store: failingStore(),
      pepper: PEPPER,
    });

    expect(result).toEqual({ allowed, retryAfterS: allowed ? 0 : 60, degraded: true });
  });
});

describe("keepAliveStore", () => {
  it("envoie une commande légère (ping) au store", async () => {
    const store = memoryStore();

    await keepAliveStore({ store });

    expect(store.ping).toHaveBeenCalledTimes(1);
    expect(store.incr).not.toHaveBeenCalled();
  });

  it("erreur du store → propagée (le workflow doit échouer visiblement)", async () => {
    await expect(keepAliveStore({ store: failingStore() })).rejects.toThrow(/injoignable/);
  });
});

describe("clientIp", () => {
  const headers = (init: Record<string, string>) => new Headers(init);

  it.each<[string, Record<string, string>, string]>([
    ["en-tête absent (local, hors Vercel)", {}, "unknown"],
    ["x-forwarded-for ignoré", { "x-forwarded-for": "198.51.100.7" }, "unknown"],
    ["IPv4", { "x-real-ip": "192.0.2.10" }, "192.0.2.10"],
    ["IPv4 avec espaces", { "x-real-ip": "  192.0.2.10 " }, "192.0.2.10"],
    ["valeur invalide", { "x-real-ip": "pas-une-ip" }, "unknown"],
    ["liste", { "x-real-ip": "192.0.2.10, 198.51.100.7" }, "unknown"],
    ["vide", { "x-real-ip": "" }, "unknown"],
    ["IPv6 complète → /64", { "x-real-ip": "2001:db8:1:2:3:4:5:6" }, "2001:db8:1:2::/64"],
    ["IPv6 compressée, majuscules", { "x-real-ip": "2001:DB8:1:2::1" }, "2001:db8:1:2::/64"],
    ["IPv6 zéros en tête", { "x-real-ip": "2001:0db8:0001:0002::1" }, "2001:db8:1:2::/64"],
    ["IPv6 courte", { "x-real-ip": "2001:db8::1" }, "2001:db8:0:0::/64"],
    ["IPv6 non spécifiée", { "x-real-ip": "::" }, "0:0:0:0::/64"],
    ["IPv4 mappée en IPv6", { "x-real-ip": "::ffff:192.0.2.10" }, "192.0.2.10"],
    ["IPv4 mappée en hexadécimal", { "x-real-ip": "::ffff:c000:20a" }, "192.0.2.10"],
    ["IPv6 avec zone", { "x-real-ip": "fe80::1%eth0" }, "fe80:0:0:0::/64"],
    [
      "IPv6 avec IPv4 finale non mappée",
      { "x-real-ip": "64:ff9b::192.0.2.10" },
      "64:ff9b:0:0::/64",
    ],
  ])("%s", (_label, init, expected) => {
    expect(clientIp(headers(init))).toBe(expected);
  });

  it("même /64 → même valeur (l'abonné ne contourne pas la limite en changeant d'adresse)", () => {
    expect(clientIp(headers({ "x-real-ip": "2001:db8:1:2::aaaa" }))).toBe(
      clientIp(headers({ "x-real-ip": "2001:db8:1:2:ffff:ffff:ffff:ffff" })),
    );
  });
});
