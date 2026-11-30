import "server-only";

import { type DocumentData, Timestamp } from "firebase-admin/firestore";

import { type AuditEvent, type AuditPayload, appendAuditLog } from "@/lib/audit/log";
import { isGuestEmail } from "@/lib/auth/policy";
import { createSession } from "@/lib/auth/session";
import { OtpEmailError } from "@/lib/email/send-otp";
import { getDb } from "@/lib/firestore/admin";
import { COLLECTIONS } from "@/lib/firestore/collections";
import { generateOtp, hmacHex, safeEqualHex } from "@/lib/security/crypto";
import { normalizeEmail, subjectKeyFor } from "@/lib/security/pii";
import { checkLimit, type LimitName, type LimitStore } from "@/lib/security/rate-limit";

/** Validité d'un code : 10 minutes. */
export const OTP_TTL_MS = 10 * 60 * 1000;
/** Essais par code ; au 5e échec, le code est supprimé. */
export const OTP_MAX_ATTEMPTS = 5;

const CODE_PATTERN = /^\d{6}$/;

/** Empreinte du code, liée à son sujet, avec séparation des domaines (`otp:v1:`). */
export function otpCodeHash(subjectKey: string, code: string, pepper: string): string {
  return hmacHex(pepper, `otp:v1:${subjectKey}:${code}`);
}

export type OtpDeps = {
  pepper: string;
  limitStore: LimitStore;
  /** Envoi réel (`sendOtpEmail` de `@/lib/email/send-otp`) ; toujours simulé en test. */
  sendOtpEmail: (to: string, code: string) => Promise<void>;
  /** `after` de `next/server` en production : exécution après la réponse HTTP. */
  schedule: (task: () => Promise<void>) => void;
};

export type RequestOtpResult =
  { outcome: "accepted" } | { outcome: "rate_limited"; retryAfterS: number };

export type VerifyOtpResult =
  | { ok: true; token: string; expiresAt: Date }
  | { ok: false; reason: "rate_limited"; retryAfterS: number }
  | { ok: false; reason: "invalid" }
  | { ok: false; reason: "session_error" };

/**
 * Audit en meilleur effort : un échec du journal ne bloque jamais le parcours. Filet :
 * `console.error` avec un texte fixe, le nom de l'événement et l'étape, jamais l'erreur.
 */
async function audit(event: AuditEvent, payload: AuditPayload, now: Date, stage: string) {
  try {
    await appendAuditLog(event, payload, now);
  } catch {
    console.error("Échec d'écriture du journal d'audit.", event, stage);
  }
}

/** Contrôle les limites dans l'ordre, avec court-circuit au premier refus. */
async function enforceLimits(
  checks: ReadonlyArray<readonly [LimitName, string]>,
  now: Date,
  deps: { pepper: string; limitStore: LimitStore },
): Promise<{ retryAfterS: number | null; degraded: LimitName[] }> {
  const degraded: LimitName[] = [];
  for (const [name, identifier] of checks) {
    const result = await checkLimit(name, identifier, now, {
      store: deps.limitStore,
      pepper: deps.pepper,
    });
    if (result.degraded) degraded.push(name);
    if (!result.allowed) return { retryAfterS: result.retryAfterS, degraded };
  }
  return { retryAfterS: null, degraded };
}

/** Exécuté après la réponse : recherche de l'invité, création du code, envoi. Ne lève jamais. */
async function issueCode(rawEmail: string, now: Date, deps: OtpDeps): Promise<void> {
  const subject = subjectKeyFor(rawEmail, deps.pepper);
  const email = normalizeEmail(rawEmail);
  if (subject === null || email === null || !isGuestEmail(email)) {
    await audit("otp.requested", { outcome: "not_eligible" }, now, "eligibility");
    return;
  }

  let stage: "lookup" | "store" | "send" = "lookup";
  try {
    const guest = await getDb().collection(COLLECTIONS.guests).doc(subject).get();
    if (guest.data()?.status !== "active") {
      await audit("otp.requested", { outcome: "not_eligible" }, now, "eligibility");
      return;
    }
    stage = "store";
    const code = generateOtp();
    // Un nouveau code remplace l'ancien (et remet les essais à zéro).
    await getDb()
      .collection(COLLECTIONS.otp)
      .doc(subject)
      .set({
        codeHash: otpCodeHash(subject, code, deps.pepper),
        expiresAt: new Date(now.getTime() + OTP_TTL_MS),
        attempts: 0,
        createdAt: now,
      });
    stage = "send";
    await deps.sendOtpEmail(email, code);
  } catch (error) {
    // Jamais le message d'erreur (il peut citer l'adresse) : étape, sujet, statut HTTP.
    const payload: AuditPayload = { stage, subject };
    if (error instanceof OtpEmailError && error.httpStatus !== undefined) {
      payload.httpStatus = error.httpStatus;
    }
    await audit("otp.request.failed", payload, now, stage);
    return;
  }
  await audit("otp.requested", { subject, outcome: "sent" }, now, "sent");
}

/**
 * Demande de code. Avant la réponse : **uniquement** les limites (`otpRequestIp`, puis
 * `otpRequestEmail`, puis `otpRequestEmailDaily`, court-circuit au premier refus), donc
 * le même travail pour toute adresse. Tout le reste est planifié par `deps.schedule`.
 */
export async function requestOtp(
  rawEmail: string,
  ip: string,
  now: Date,
  deps: OtpDeps,
): Promise<RequestOtpResult> {
  const { retryAfterS, degraded } = await enforceLimits(
    [
      ["otpRequestIp", ip],
      ["otpRequestEmail", rawEmail],
      ["otpRequestEmailDaily", rawEmail],
    ],
    now,
    deps,
  );
  deps.schedule(async () => {
    for (const limit of degraded) await audit("ratelimit.degraded", { limit }, now, "limits");
    if (retryAfterS === null) await issueCode(rawEmail, now, deps);
  });
  return retryAfterS === null ? { outcome: "accepted" } : { outcome: "rate_limited", retryAfterS };
}

type OtpDoc = { codeHash: string; expiresAt: Timestamp; attempts: number };

function toOtpDoc(data: DocumentData | undefined): OtpDoc | null {
  if (
    typeof data?.codeHash !== "string" ||
    !(data.expiresAt instanceof Timestamp) ||
    typeof data.attempts !== "number"
  ) {
    return null;
  }
  return { codeHash: data.codeHash, expiresAt: data.expiresAt, attempts: data.attempts };
}

type Outcome = "success" | "no_code" | "expired" | "inactive" | "wrong_code" | "locked";

/**
 * Vérification d'un code. Limites `otpVerifyIp` puis `otpVerifyEmailDaily` avant toute
 * lecture. Puis une transaction (verrou pessimiste sur `otp` et `guests`) : deux
 * vérifications simultanées du bon code ne créent qu'une session.
 */
export async function verifyOtp(
  rawEmail: string,
  code: string,
  ip: string,
  now: Date,
  deps: { pepper: string; limitStore: LimitStore },
): Promise<VerifyOtpResult> {
  const { retryAfterS, degraded } = await enforceLimits(
    [
      ["otpVerifyIp", ip],
      ["otpVerifyEmailDaily", rawEmail],
    ],
    now,
    deps,
  );
  for (const limit of degraded) await audit("ratelimit.degraded", { limit }, now, "limits");
  if (retryAfterS !== null) return { ok: false, reason: "rate_limited", retryAfterS };

  const subject = subjectKeyFor(rawEmail, deps.pepper);
  const email = normalizeEmail(rawEmail);
  if (!CODE_PATTERN.test(code) || subject === null || email === null) {
    await audit("otp.verify.failed", { reason: "malformed" }, now, "verify");
    return { ok: false, reason: "invalid" };
  }
  if (!isGuestEmail(email)) {
    await audit("otp.verify.failed", { reason: "not_eligible" }, now, "verify");
    return { ok: false, reason: "invalid" };
  }

  const db = getDb();
  const otpRef = db.collection(COLLECTIONS.otp).doc(subject);
  const guestRef = db.collection(COLLECTIONS.guests).doc(subject);
  const outcome = await db.runTransaction(async (tx): Promise<Outcome> => {
    const [otpSnap, guestSnap] = await tx.getAll(otpRef, guestRef);
    const stored = toOtpDoc(otpSnap?.data());
    if (stored === null) {
      if (otpSnap?.exists) tx.delete(otpRef);
      return "no_code";
    }
    if (now.getTime() >= stored.expiresAt.toMillis()) {
      tx.delete(otpRef);
      return "expired";
    }
    if (guestSnap?.data()?.status !== "active") {
      tx.delete(otpRef);
      return "inactive";
    }
    if (safeEqualHex(otpCodeHash(subject, code, deps.pepper), stored.codeHash)) {
      tx.delete(otpRef);
      return "success";
    }
    const attempts = stored.attempts + 1;
    if (attempts >= OTP_MAX_ATTEMPTS) {
      tx.delete(otpRef);
      return "locked";
    }
    tx.update(otpRef, { attempts });
    return "wrong_code";
  });

  if (outcome === "locked") {
    await audit("otp.locked", { subject }, now, "verify");
    return { ok: false, reason: "invalid" };
  }
  if (outcome !== "success") {
    await audit("otp.verify.failed", { subject, reason: outcome }, now, "verify");
    return { ok: false, reason: "invalid" };
  }

  // Code consommé dans la transaction : une seule session possible.
  let session: { token: string; expiresAt: Date };
  try {
    session = await createSession({ subjectType: "guest", subjectKey: subject }, now);
  } catch {
    await audit("otp.verify.failed", { subject, reason: "session_error" }, now, "session");
    return { ok: false, reason: "session_error" };
  }
  await audit("otp.verify.success", { subject }, now, "verify");
  return { ok: true, token: session.token, expiresAt: session.expiresAt };
}
