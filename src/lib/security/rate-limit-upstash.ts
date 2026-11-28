import "server-only";

import { Redis, type RedisConfigNodejs } from "@upstash/redis";

import type { LimitStore } from "@/lib/security/rate-limit";

/** Délai maximal d'une requête Upstash ; au-delà, erreur (voir `onStoreError`). */
export const UPSTASH_TIMEOUT_MS = 2000;

/** Transaction minimale utilisée (MULTI / EXEC). */
export type UpstashTransaction = {
  incr(key: string): UpstashTransaction;
  pexpire(key: string, milliseconds: number): UpstashTransaction;
  exec(): Promise<unknown[]>;
};

/** Sous-ensemble du client `@upstash/redis` utilisé : injectable en test. */
export type UpstashClient = {
  multi(): UpstashTransaction;
  get(key: string): Promise<unknown>;
  ping(): Promise<unknown>;
};

function unexpected(): Error {
  return new Error("réponse Upstash inattendue.");
}

/**
 * Options du client (vérifiées dans `@upstash/redis` 1.41.0, `nodejs.js`) :
 * - `retry: { retries: 0 }` : une seule tentative. `retry: false` en ferait deux
 *   (`attempts: 1`, l. 154-156, avec la boucle `i <= attempts`, l. 196) ;
 * - `signal` en **fonction** : un délai dépassé lève une erreur (l. 204-205). Un
 *   `AbortSignal` passé en objet rendrait une fausse réponse `null` (l. 206-217) ;
 * - `enableTelemetry: false` : aucun en-tête de télémétrie envoyé à Upstash.
 */
export function upstashClientOptions(config: { url: string; token: string }): RedisConfigNodejs {
  return {
    url: config.url,
    token: config.token,
    retry: { retries: 0 },
    signal: () => AbortSignal.timeout(UPSTASH_TIMEOUT_MS),
    enableTelemetry: false,
  };
}

/** Store des limites au-dessus d'un client Upstash. */
export function storeFromClient(client: UpstashClient): LimitStore {
  return {
    async incr(key, ttlMs) {
      // INCR et PEXPIRE dans la même transaction : aucune clé sans expiration.
      const [value] = await client.multi().incr(key).pexpire(key, ttlMs).exec();
      if (typeof value !== "number" || !Number.isInteger(value)) throw unexpected();
      return value;
    },
    async get(key) {
      const raw = await client.get(key);
      if (raw === null) return 0;
      const value = typeof raw === "number" || typeof raw === "string" ? Number(raw) : Number.NaN;
      if (!Number.isInteger(value) || value < 0) throw unexpected();
      return value;
    },
    async ping() {
      await client.ping();
    },
  };
}

/** Store Upstash de production (`UPSTASH_REDIS_REST_URL` / `_TOKEN`, fournis par l'appelant). */
export function createUpstashStore(config: { url: string; token: string }): LimitStore {
  return storeFromClient(new Redis(upstashClientOptions(config)));
}
