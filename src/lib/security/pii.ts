import { hmacHex } from "./crypto";

const CONTROL_CHARACTER = /\p{Cc}/u;

/**
 * Normalise un e-mail : trim, minuscules, NFC.
 * `null` s'il ne contient pas exactement un `@`, si la partie locale ou le domaine est vide,
 * ou s'il contient un caractère de contrôle.
 */
export function normalizeEmail(raw: string): string | null {
  const email = raw.trim().toLowerCase().normalize("NFC");
  if (CONTROL_CHARACTER.test(email)) return null;
  const parts = email.split("@");
  if (parts.length !== 2 || parts.some((part) => part === "")) return null;
  return email;
}

/** Empreinte d'une donnée personnelle (HMAC-SHA256 + pepper). */
export function hashPii(value: string, pepper: string): string {
  return hmacHex(pepper, value);
}

/** Remplace chaque secret par `***` (le plus long d'abord, secrets vides ignorés). */
export function redact(text: string, secrets: string[]): string {
  return secrets
    .filter((secret) => secret.length > 0)
    .sort((a, b) => b.length - a.length)
    .reduce((result, secret) => result.split(secret).join("***"), text);
}

/**
 * Clé de sujet (documents `guests`, `members`, `otp`, sessions) : `normalizeEmail` puis
 * `hashPii`. **Seule fonction autorisée** pour calculer un `subjectKey`. `null` si
 * l'adresse est refusée par `normalizeEmail`.
 */
export function subjectKeyFor(rawEmail: string, pepper: string): string | null {
  const email = normalizeEmail(rawEmail);
  return email === null ? null : hashPii(email, pepper);
}
