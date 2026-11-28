import "server-only";

import { isIP } from "node:net";

import { hmacHex } from "@/lib/security/crypto";
import { normalizeEmail } from "@/lib/security/pii";

export type LimitName =
  | "otpRequestEmail"
  | "otpRequestIp"
  | "otpVerifyIp"
  | "googleLoginIp"
  | "otpRequestEmailDaily"
  | "otpVerifyEmailDaily";

/**
 * `onStoreError` : comportement si le store (Upstash) est injoignable ou en erreur.
 * - `deny` : parcours invité (le vrai rempart contre la force brute des codes) ;
 * - `allow` : connexion Google (déjà protégée par l'ID token, le domaine et la liste blanche).
 */
export type LimitConfig = { max: number; windowMs: number; onStoreError: "deny" | "allow" };

const MINUTE_MS = 60 * 1000;
const DAY_MS = 24 * 60 * MINUTE_MS;

/**
 * Les plafonds quotidiens par adresse bornent la force brute d'un code invité,
 * même avec beaucoup d'IP : au plus 10 codes demandés et 10 essais par jour et par
 * adresse (au lieu de 288 codes × 5 essais avec la seule limite de 15 min).
 */
export const LIMITS: Readonly<Record<LimitName, LimitConfig>> = {
  otpRequestEmail: { max: 3, windowMs: 15 * MINUTE_MS, onStoreError: "deny" },
  otpRequestIp: { max: 10, windowMs: 60 * MINUTE_MS, onStoreError: "deny" },
  otpVerifyIp: { max: 20, windowMs: 60 * MINUTE_MS, onStoreError: "deny" },
  googleLoginIp: { max: 30, windowMs: 60 * MINUTE_MS, onStoreError: "allow" },
  otpRequestEmailDaily: { max: 10, windowMs: DAY_MS, onStoreError: "deny" },
  otpVerifyEmailDaily: { max: 10, windowMs: DAY_MS, onStoreError: "deny" },
};

/** Limites dont l'identifiant est une adresse e-mail (normalisée avant hachage). */
const EMAIL_LIMITS: ReadonlySet<LimitName> = new Set<LimitName>([
  "otpRequestEmail",
  "otpRequestEmailDaily",
  "otpVerifyEmailDaily",
]);

/** Délai indiqué au client quand le store est en panne et que la limite refuse. */
const STORE_ERROR_RETRY_AFTER_S = 60;

/**
 * Store des compteurs. Toute erreur est levée (jamais de valeur par défaut silencieuse).
 * - `incr` : INCR puis PEXPIRE(`ttlMs`) **atomiques** ; rend la nouvelle valeur ;
 * - `get` : valeur courante, 0 si la clé n'existe pas ;
 * - `ping` : commande légère (maintien en activité de la base).
 */
export type LimitStore = {
  incr(key: string, ttlMs: number): Promise<number>;
  get(key: string): Promise<number>;
  ping(): Promise<void>;
};

/** `degraded: true` : le store a échoué ; l'appelant journalise `ratelimit.degraded`. */
export type LimitResult = { allowed: boolean; retryAfterS: number; degraded?: true };

/**
 * Identifiant haché par HMAC (poivre `PII_PEPPER`), avec séparation des domaines :
 * la clé d'une adresse diffère de son `subjectKey` Firestore et d'une limite à l'autre.
 */
function limitDigest(name: LimitName, identifier: string, pepper: string): string {
  return hmacHex(pepper, `ratelimit:${name}:${identifier}`);
}

/**
 * Fenêtre glissante (deux fenêtres fixes, la précédente pondérée par le temps qui
 * lui reste) : pas de rafale double à la bascule. Calcul en entiers (ms), sans
 * arrondi flottant. La demande courante est comptée, même refusée.
 */
export async function checkLimit(
  name: LimitName,
  identifier: string,
  now: Date,
  deps: { store: LimitStore; pepper: string },
): Promise<LimitResult> {
  const config = LIMITS[name];
  let value = identifier;
  if (EMAIL_LIMITS.has(name)) {
    const email = normalizeEmail(identifier);
    // Adresse invalide : rien à limiter par e-mail (la limite par IP s'applique).
    if (email === null) return { allowed: true, retryAfterS: 0 };
    value = email;
  }

  const base = `${name}:${limitDigest(name, value, deps.pepper)}`;
  const nowMs = now.getTime();
  const windowIndex = Math.floor(nowMs / config.windowMs);
  const elapsedMs = nowMs - windowIndex * config.windowMs;

  try {
    const refused = {
      allowed: false,
      retryAfterS: Math.ceil((config.windowMs - elapsedMs) / 1000),
    };
    const current = await deps.store.incr(`${base}:${windowIndex}`, 2 * config.windowMs);
    // Déjà au-delà du max : refus exact sans GET (une requête Upstash de moins par attaque).
    if (current > config.max) return refused;
    const previous = await deps.store.get(`${base}:${windowIndex - 1}`);
    const weighted = previous * (config.windowMs - elapsedMs) + current * config.windowMs;
    if (weighted <= config.max * config.windowMs) return { allowed: true, retryAfterS: 0 };
    return refused;
  } catch {
    return config.onStoreError === "allow"
      ? { allowed: true, retryAfterS: 0, degraded: true }
      : { allowed: false, retryAfterS: STORE_ERROR_RETRY_AFTER_S, degraded: true };
  }
}

/**
 * Commande légère envoyée au store pour qu'Upstash n'archive pas une base inactive.
 * Appelée par la synchronisation horaire (S2). Les erreurs sont propagées.
 */
export async function keepAliveStore(deps: { store: LimitStore }): Promise<void> {
  await deps.store.ping();
}

/** Développe une IPv6 valide (sans zone) en 8 groupes numériques. */
function ipv6Groups(ip: string): number[] {
  let text = ip;
  const lastColon = text.lastIndexOf(":");
  const tail = text.slice(lastColon + 1);
  if (tail.includes(".")) {
    // IPv4 finale (`::ffff:192.0.2.10`) : convertie en deux groupes.
    const [a = 0, b = 0, c = 0, d = 0] = tail.split(".").map(Number);
    text = `${text.slice(0, lastColon + 1)}${((a << 8) | b).toString(16)}:${((c << 8) | d).toString(16)}`;
  }
  const [head = "", rest] = text.split("::");
  const left = head === "" ? [] : head.split(":");
  const right = rest === undefined || rest === "" ? [] : rest.split(":");
  const missing = 8 - left.length - right.length;
  return [...left, ...Array<string>(missing).fill("0"), ...right].map((group) =>
    Number.parseInt(group, 16),
  );
}

/**
 * IP du client pour les limites : en-tête `x-real-ip`, celui que lit le helper
 * officiel `ipAddress()` de Vercel. `x-forwarded-for` n'est jamais lu. Hors Vercel
 * (local), ou valeur absente ou invalide → `"unknown"`. IPv6 → préfixe /64 (un
 * abonné dispose de tout son /64) ; IPv4 mappée en IPv6 → IPv4.
 */
export function clientIp(headers: Headers): string {
  const raw = headers.get("x-real-ip")?.trim() ?? "";
  // Zone IPv6 (`fe80::1%eth0`) retirée avant validation.
  const ip = raw.replace(/%.*$/u, "");
  const version = isIP(ip);
  if (version === 4) return ip;
  if (version !== 6) return "unknown";

  const groups = ipv6Groups(ip.toLowerCase());
  const isV4Mapped = groups.slice(0, 5).every((group) => group === 0) && groups[5] === 0xffff;
  if (isV4Mapped) {
    const [high = 0, low = 0] = groups.slice(6);
    return [high >> 8, high & 0xff, low >> 8, low & 0xff].join(".");
  }
  return `${groups
    .slice(0, 4)
    .map((group) => group.toString(16))
    .join(":")}::/64`;
}
