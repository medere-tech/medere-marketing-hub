import "server-only";

import { z } from "zod";

const LOCAL_HOSTNAMES = ["localhost", "127.0.0.1"];
const PRIVATE_KEY_HEADER = "-----BEGIN PRIVATE KEY-----";
const EXPECTED_RESEND_FROM = "Médéré Marketing Hub <codes@notifications.medere.fr>";

const ENV_NAMES = [
  "APP_ORIGIN",
  "FIREBASE_PROJECT_ID",
  "FIREBASE_CLIENT_EMAIL",
  "FIREBASE_PRIVATE_KEY",
  "PII_PEPPER",
  "RESEND_API_KEY",
  "RESEND_FROM",
  "UPSTASH_REDIS_REST_URL",
  "UPSTASH_REDIS_REST_TOKEN",
  "GOOGLE_CLIENT_ID",
] as const;

/**
 * ID de client OAuth « Application Web » : seul le suffixe est contrôlé. Format montré par
 * la doc officielle (« 1234567890-abc123def456.apps.googleusercontent.com »,
 * https://developers.google.com/identity/gsi/web/guides/get-google-api-clientid) ; la partie
 * avant le suffixe n'y est pas spécifiée, on n'exige donc que des caractères sûrs.
 */
const GOOGLE_CLIENT_ID_PATTERN = /^[0-9A-Za-z][0-9A-Za-z-]*\.apps\.googleusercontent\.com$/;

function isHttpsUrl(value: string): boolean {
  return URL.canParse(value) && new URL(value).protocol === "https:";
}

/**
 * Origine nue (égale à `new URL(v).origin`) :
 * - sur Vercel (VERCEL_ENV défini) → https obligatoire ;
 * - hors Vercel (machine locale, e2e) → https, ou http sur localhost / 127.0.0.1 uniquement.
 */
function isValidAppOrigin(value: string, onVercel: boolean): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  if (url.origin !== value) return false;
  if (url.protocol === "https:") return true;
  return !onVercel && url.protocol === "http:" && LOCAL_HOSTNAMES.includes(url.hostname);
}

function buildSchema(onVercel: boolean) {
  return z.object({
    APP_ORIGIN: z.string().refine((value) => isValidAppOrigin(value, onVercel)),
    FIREBASE_PROJECT_ID: z.string(),
    FIREBASE_CLIENT_EMAIL: z.email(),
    FIREBASE_PRIVATE_KEY: z
      .string()
      .transform((value) => value.replaceAll("\\n", "\n"))
      .refine((value) => value.startsWith(PRIVATE_KEY_HEADER)),
    PII_PEPPER: z.string().min(32),
    RESEND_API_KEY: z.string().startsWith("re_"),
    RESEND_FROM: z.literal(EXPECTED_RESEND_FROM),
    UPSTASH_REDIS_REST_URL: z.string().refine(isHttpsUrl),
    UPSTASH_REDIS_REST_TOKEN: z.string(),
    GOOGLE_CLIENT_ID: z.string().regex(GOOGLE_CLIENT_ID_PATTERN),
  });
}

export type Env = z.infer<ReturnType<typeof buildSchema>>;

/** Erreur de configuration : ne cite que des NOMS de variables, jamais de valeur. */
export class EnvError extends Error {
  constructor(missing: string[], invalid: string[]) {
    const parts: string[] = [];
    if (missing.length > 0) parts.push(`manquantes : ${missing.join(", ")}`);
    if (invalid.length > 0) parts.push(`invalides : ${invalid.join(", ")}`);
    super(`Variables d'environnement ${parts.join(" ; ")}`);
    this.name = "EnvError";
  }
}

export function parseEnv(raw: Record<string, string | undefined>): Env {
  const missing = ENV_NAMES.filter((name) => (raw[name] ?? "") === "");
  const input = Object.fromEntries(
    ENV_NAMES.filter((name) => !missing.includes(name)).map((name) => [name, raw[name]]),
  );
  // Le schéma exige toutes les clés : un succès implique qu'aucune ne manque.
  const result = buildSchema((raw.VERCEL_ENV ?? "") !== "").safeParse(input);
  if (result.success) return result.data;

  const missingNames: readonly string[] = missing;
  const invalid = [...new Set(result.error.issues.map((issue) => String(issue.path[0])))].filter(
    (name) => !missingNames.includes(name),
  );
  throw new EnvError([...missing], invalid);
}

let cached: Env | undefined;

/** Variables d'environnement validées (serveur uniquement, mémoïsées). */
export function getEnv(): Env {
  cached ??= parseEnv(process.env);
  return cached;
}
