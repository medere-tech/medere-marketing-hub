import { vi } from "vitest";

import type { LimitStore } from "@/lib/security/rate-limit";

/** Store de limites en mémoire pour les tests : jamais Upstash. */
export function memoryLimitStore() {
  const counters = new Map<string, number>();
  const store = {
    counters,
    incr: vi.fn(async (key: string) => {
      const value = (counters.get(key) ?? 0) + 1;
      counters.set(key, value);
      return value;
    }),
    get: vi.fn(async (key: string) => counters.get(key) ?? 0),
    ping: vi.fn(async () => undefined),
  };
  return store satisfies LimitStore;
}

/** Store en panne : toute commande échoue. */
export function failingLimitStore(): LimitStore {
  const fail = async (): Promise<never> => {
    throw new Error("store injoignable (simulé)");
  };
  return { incr: fail, get: fail, ping: fail };
}
