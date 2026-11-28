import { afterEach, describe, expect, it, vi } from "vitest";

import {
  createUpstashStore,
  storeFromClient,
  UPSTASH_TIMEOUT_MS,
  type UpstashClient,
  upstashClientOptions,
} from "@/lib/security/rate-limit-upstash";

type Op = [string, ...unknown[]];

/** Faux client : enregistre les commandes, ne touche jamais Upstash. */
function fakeClient(options: { execResult?: unknown[]; getResult?: unknown } = {}) {
  const transactions: Op[][] = [];
  const client = {
    multi: vi.fn(() => {
      const ops: Op[] = [];
      const tx = {
        incr(key: string) {
          ops.push(["incr", key]);
          return tx;
        },
        pexpire(key: string, ms: number) {
          ops.push(["pexpire", key, ms]);
          return tx;
        },
        exec: vi.fn(async () => {
          transactions.push(ops);
          return options.execResult ?? [4, 1];
        }),
      };
      return tx;
    }),
    get: vi.fn(async () => options.getResult ?? null),
    ping: vi.fn(async () => "PONG"),
  };
  return { client: client as unknown as UpstashClient, raw: client, transactions };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("storeFromClient : incr", () => {
  it("INCR puis PEXPIRE(ttl) dans UNE seule transaction ; rend le compteur", async () => {
    const { client, raw, transactions } = fakeClient({ execResult: [4, 1] });

    const value = await storeFromClient(client).incr("otpRequestIp:abc:1", 7_200_000);

    expect(value).toBe(4);
    expect(raw.multi).toHaveBeenCalledTimes(1);
    expect(transactions).toEqual([
      [
        ["incr", "otpRequestIp:abc:1"],
        ["pexpire", "otpRequestIp:abc:1", 7_200_000],
      ],
    ]);
  });

  it.each<[string, unknown[]]>([
    ["résultat null (requête interrompue)", [null, 1]],
    ["résultat non numérique", ["x", 1]],
    ["résultat vide", []],
  ])("%s → erreur", async (_label, execResult) => {
    const { client } = fakeClient({ execResult });

    await expect(storeFromClient(client).incr("k", 1)).rejects.toThrow(
      /réponse Upstash inattendue/,
    );
  });
});

describe("storeFromClient : get", () => {
  it.each<[string, unknown, number]>([
    ["clé absente", null, 0],
    ["nombre", 5, 5],
    ["chaîne numérique", "5", 5],
  ])("%s → %s", async (_label, getResult, expected) => {
    const { client } = fakeClient({ getResult });

    expect(await storeFromClient(client).get("k")).toBe(expected);
  });

  it.each<[string, unknown]>([
    ["chaîne non numérique", "x"],
    ["objet", { a: 1 }],
    ["négatif", -1],
  ])("%s → erreur", async (_label, getResult) => {
    const { client } = fakeClient({ getResult });

    await expect(storeFromClient(client).get("k")).rejects.toThrow(/réponse Upstash inattendue/);
  });
});

describe("storeFromClient : ping", () => {
  it("appelle PING", async () => {
    const { client, raw } = fakeClient();

    await storeFromClient(client).ping();

    expect(raw.ping).toHaveBeenCalledTimes(1);
  });
});

describe("upstashClientOptions", () => {
  it("aucune nouvelle tentative, délai de 2 s par requête, sans télémétrie", () => {
    const timeout = vi.spyOn(AbortSignal, "timeout");

    const options = upstashClientOptions({
      url: "https://exemple.invalid",
      token: "jeton-de-test",
    });

    expect(UPSTASH_TIMEOUT_MS).toBe(2000);
    expect(options.url).toBe("https://exemple.invalid");
    expect(options.token).toBe("jeton-de-test");
    expect(options.retry).toEqual({ retries: 0 });
    expect(options.enableTelemetry).toBe(false);
    // Fonction (et non objet) : un délai dépassé lève une erreur au lieu de rendre null.
    expect(typeof options.signal).toBe("function");
    const signal = (options.signal as () => AbortSignal)();
    expect(signal).toBeInstanceOf(AbortSignal);
    expect(signal.aborted).toBe(false);
    expect(timeout).toHaveBeenCalledWith(2000);
  });
});

describe("createUpstashStore", () => {
  it("construit un store (aucun appel réseau à la construction)", () => {
    const fetchSpy = vi.spyOn(globalThis, "fetch");

    const store = createUpstashStore({ url: "https://exemple.invalid", token: "jeton-de-test" });

    expect(typeof store.incr).toBe("function");
    expect(typeof store.get).toBe("function");
    expect(typeof store.ping).toBe("function");
    expect(fetchSpy).not.toHaveBeenCalled();
  });
});
