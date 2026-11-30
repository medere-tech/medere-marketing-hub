import "server-only";

import { Timestamp } from "firebase-admin/firestore";

import { getDb } from "@/lib/firestore/admin";
import { COLLECTIONS } from "@/lib/firestore/collections";

/** Événements journalisés (liste fermée, vérifiée aussi à l'exécution). */
export const AUDIT_EVENTS = [
  "login.google.success",
  "login.google.refused",
  "otp.requested",
  "otp.verify.success",
  "otp.verify.failed",
  "otp.locked",
  "logout",
  "member.added",
  "member.role_changed",
  "member.deactivated",
  "member.reactivated",
  "member.deleted",
  "guest.added",
  "guest.revoked",
  "guest.reactivated",
  "guest.deleted",
  "sessions.revoked",
  "admin.refused",
  "ratelimit.degraded",
  "otp.request.failed",
  "request.ip_unknown",
] as const;

export type AuditEvent = (typeof AUDIT_EVENTS)[number];

export type AuditPayload = Record<string, string | number | boolean>;

/** Raison du refus : non sensible, ne contient jamais la clé ni la valeur. */
export type AuditPiiReason =
  | "at_sign"
  | "digits"
  | "key_format"
  | "forbidden_key"
  | "symbol_key"
  | "too_many_keys"
  | "too_long"
  | "non_finite"
  | "number_too_large"
  | "type";

/** Payload refusé. Message générique : il finit dans les logs, il ne cite rien du payload. */
export class AuditPiiError extends Error {
  readonly reason: AuditPiiReason;

  constructor(reason: AuditPiiReason) {
    super("payload d'audit refusé : donnée personnelle ou format interdit.");
    this.name = "AuditPiiError";
    this.reason = reason;
  }
}

const MAX_KEYS = 20;
const MAX_VALUE_LENGTH = 200;
/** Borne des nombres (valeur absolue) : un compteur d'audit n'y arrive jamais ; un téléphone converti en nombre, si. */
const MAX_ABS_NUMBER = 100_000_000;
/** Exclut `@`, les points (chemins de champs Firestore) et `__name__`. */
const KEY_PATTERN = /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/;
/** Noms de clés interdits, comparés en entier et sans tenir compte de la casse. */
const FORBIDDEN_KEYS: ReadonlySet<string> = new Set([
  "email",
  "mail",
  "phone",
  "tel",
  "telephone",
  "rpps",
  "token",
  "password",
  "secret",
  "ip",
]);
/** Empreinte SHA-256 / HMAC-SHA256 : exemptée de la seule règle des chiffres. */
const HEX_DIGEST_PATTERN = /^[0-9a-f]{64}$/;
/** Téléphone, RPPS… : 10 chiffres décimaux consécutifs ou plus (tout système d'écriture). */
const TEN_DIGITS_PATTERN = /\p{Nd}{10,}/u;
/** Séparateurs retirés avant un second contrôle des chiffres (`06 12 34 56 78`). */
const SEPARATORS_PATTERN = /[\s.\-()+]/gu;

const KNOWN_EVENTS: ReadonlySet<string> = new Set(AUDIT_EVENTS);

function textReason(raw: string): AuditPiiReason | null {
  // NFKC : `＠` et les chiffres pleine largeur deviennent `@` et 0-9.
  const text = raw.normalize("NFKC");
  if (text.includes("@")) return "at_sign";
  if (HEX_DIGEST_PATTERN.test(text)) return null;
  if (
    TEN_DIGITS_PATTERN.test(text) ||
    TEN_DIGITS_PATTERN.test(text.replace(SEPARATORS_PATTERN, ""))
  ) {
    return "digits";
  }
  return null;
}

function keyReason(key: string): AuditPiiReason | null {
  const reason = textReason(key);
  if (reason) return reason;
  if (!KEY_PATTERN.test(key)) return "key_format";
  if (FORBIDDEN_KEYS.has(key.toLowerCase())) return "forbidden_key";
  return null;
}

function valueReason(value: unknown): AuditPiiReason | null {
  if (typeof value === "boolean") return null;
  if (typeof value === "number") {
    if (!Number.isFinite(value)) return "non_finite";
    if (Math.abs(value) >= MAX_ABS_NUMBER) return "number_too_large";
    return textReason(String(value));
  }
  if (typeof value === "string") {
    return value.length > MAX_VALUE_LENGTH ? "too_long" : textReason(value);
  }
  return "type";
}

/**
 * Garde anti-PII, sur les noms de clés comme sur les valeurs, avant toute écriture.
 * Lève `AuditPiiError` au premier problème. Renvoie une **copie faite uniquement des
 * entrées contrôlées** (une seule lecture par `Object.entries`) : un accesseur ou un
 * `Proxy` ne peut pas rendre ensuite une autre valeur que celle qui a été vérifiée.
 */
export function assertAuditPayload(payload: unknown): AuditPayload {
  if (Object.prototype.toString.call(payload) !== "[object Object]") {
    throw new AuditPiiError("type");
  }
  const record = payload as Record<string, unknown>;
  if (Object.getOwnPropertySymbols(record).length > 0) throw new AuditPiiError("symbol_key");
  const entries = Object.entries(record);
  if (entries.length > MAX_KEYS) throw new AuditPiiError("too_many_keys");
  const checked: AuditPayload = {};
  for (const [key, value] of entries) {
    const reason = keyReason(key) ?? valueReason(value);
    if (reason) throw new AuditPiiError(reason);
    checked[key] = value as AuditPayload[string];
  }
  return checked;
}

/**
 * Ajoute un événement au journal : nouveau document `audit_log/{id automatique}`
 * `{ event, payload, occurredAt }`, créé par `create()` (jamais de `set` / `update`).
 * Événement inconnu ou payload refusé → erreur, rien d'écrit. Erreurs Firestore propagées.
 */
export async function appendAuditLog(
  event: AuditEvent,
  payload: AuditPayload,
  now: Date,
): Promise<void> {
  if (!KNOWN_EVENTS.has(event)) throw new Error("événement d'audit inconnu.");
  const checked = assertAuditPayload(payload);
  await getDb()
    .collection(COLLECTIONS.auditLog)
    .doc()
    .create({ event, payload: checked, occurredAt: Timestamp.fromDate(now) });
}
