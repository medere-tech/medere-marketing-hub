import "server-only";

import { type DocumentData, GrpcStatus, Timestamp } from "firebase-admin/firestore";

import { appendAuditLogBestEffort } from "@/lib/audit/best-effort";
import type { AuditEvent, AuditPayload } from "@/lib/audit/log";
import { isGuestEmail, isTeamEmail, type Role } from "@/lib/auth/policy";
import { revokeAllForSubject, SESSION_ABSOLUTE_MS } from "@/lib/auth/session";
import { getDb } from "@/lib/firestore/admin";
import { COLLECTIONS } from "@/lib/firestore/collections";
import { normalizeEmail, subjectKeyFor } from "@/lib/security/pii";

/** Taille maximale de chaque lecture de l'écran (membres, invités, sessions). */
export const LIST_LIMIT = 500;

export type TeamRole = Exclude<Role, "guest">;

/** Acteur (empreinte de l'admin connecté), heure et poivre : injectés, jamais lus ici. */
export type AdminContext = { actor: string; now: Date; pepper: string };

export type AdminRefusal =
  "invalid_email" | "exists" | "not_found" | "self" | "last_admin" | "not_inactive";

export type AdminResult = { ok: true } | { ok: false; reason: AdminRefusal };

export type MemberEntry = {
  subjectKey: string;
  email: string;
  role: string;
  active: boolean;
  activeSessions: number;
  lastSeenAt: Date | null;
};

export type GuestEntry = {
  subjectKey: string;
  email: string;
  status: string;
  activeSessions: number;
  lastSeenAt: Date | null;
};

export type AccessList = {
  members: MemberEntry[];
  guests: GuestEntry[];
  /** `true` si la lecture a atteint `LIST_LIMIT` : l'écran l'affiche, jamais de troncature silencieuse. */
  truncated: { members: boolean; guests: boolean; sessions: boolean };
};

const members = () => getDb().collection(COLLECTIONS.members);
const guests = () => getDb().collection(COLLECTIONS.guests);

function isAlreadyExists(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === GrpcStatus.ALREADY_EXISTS
  );
}

async function audit(event: AuditEvent, payload: AuditPayload, now: Date): Promise<void> {
  await appendAuditLogBestEffort(event, payload, now, "admin");
}

/**
 * Refus audité. `purged` : nombre de sessions fermées par une purge préalable déjà faite avant
 * le refus (course entre deux admins) — `null` si aucune purge n'a eu lieu.
 */
async function refuse(
  reason: AdminRefusal,
  action: string,
  ctx: AdminContext,
  subject?: string,
  purged: number | null = null,
): Promise<AdminResult> {
  const payload: AuditPayload = { actor: ctx.actor, action, reason };
  if (subject !== undefined) payload.subject = subject;
  if (purged !== null) payload.revokedSessions = purged;
  await audit("admin.refused", payload, ctx.now);
  return { ok: false, reason };
}

/**
 * Purge **préalable** à toute activation (ajout, réactivation, invitation, ré-invitation) : les
 * sessions d'un sujet absent ou inactif sont illégitimes, les supprimer ne coûte rien. Si elle
 * échoue, **rien n'est activé** : l'événement métier est écrit avec `revocationFailed: true,
 * applied: false`, l'erreur est relancée (500 générique) et une nouvelle tentative peut réussir.
 */
async function purgeBefore(
  event: AuditEvent,
  payload: AuditPayload,
  ctx: AdminContext,
  subject: string,
): Promise<number> {
  try {
    return await revokeAllForSubject(subject);
  } catch (error) {
    await audit(event, { ...payload, revocationFailed: true, applied: false }, ctx.now);
    throw error;
  }
}

/**
 * Révocation tracée, **après** le changement enregistré : l'événement métier est écrit dans tous
 * les cas (`try/finally`) — `revokedSessions: N` (purge préalable comprise) si la révocation
 * réussit, `revocationFailed: true` sinon ; `otpCleanupFailed: true` si les sessions sont fermées
 * mais que le nettoyage qui suit échoue. L'erreur éventuelle est relancée (500 générique).
 */
async function revokeTraced(
  event: AuditEvent,
  payload: AuditPayload,
  ctx: AdminContext,
  subject: string,
  options: { before?: number | null; cleanup?: () => Promise<void> } = {},
): Promise<void> {
  let revoked: number | null = null;
  let cleaned = false;
  try {
    revoked = await revokeAllForSubject(subject);
    await options.cleanup?.();
    cleaned = true;
  } finally {
    let traced: AuditPayload = { ...payload, revocationFailed: true };
    if (revoked !== null) {
      traced = { ...payload, revokedSessions: (options.before ?? 0) + revoked };
      if (!cleaned) traced.otpCleanupFailed = true;
    }
    await audit(event, traced, ctx.now);
  }
}

function isFailedPrecondition(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "code" in error &&
    error.code === GrpcStatus.FAILED_PRECONDITION
  );
}

/**
 * Suppression définitive (droit à l'effacement) : sessions révoquées AVANT le document, qui n'est
 * supprimé que s'il n'a pas changé depuis la lecture (précondition `lastUpdateTime`) — un sujet
 * réactivé entre-temps est conservé (`not_inactive`). Si la révocation échoue, rien n'est supprimé
 * et l'erreur est relancée. L'événement `*.deleted` (avec `revokedSessions`) est écrit **dès que
 * le document est supprimé**, avant tout nettoyage complémentaire (code OTP).
 */
async function deleteInactive(
  ref: FirebaseFirestore.DocumentReference,
  isInactive: (data: DocumentData) => boolean,
  subject: string,
  action: string,
  event: AuditEvent,
  ctx: AdminContext,
  cleanup?: () => Promise<void>,
): Promise<AdminResult> {
  const snapshot = await ref.get();
  const data = snapshot.data();
  if (data === undefined) return refuse("not_found", action, ctx, subject);
  if (!isInactive(data)) return refuse("not_inactive", action, ctx, subject);
  const revokedSessions = await revokeAllForSubject(subject);
  try {
    await ref.delete({ lastUpdateTime: snapshot.updateTime });
  } catch (error) {
    if (isFailedPrecondition(error)) return refuse("not_inactive", action, ctx, subject);
    throw error;
  }
  await audit(event, { actor: ctx.actor, subject, revokedSessions }, ctx.now);
  await cleanup?.();
  return { ok: true };
}

/** Nombre d'admins actifs, lu dans la transaction (verrou sur les documents lus). */
async function activeAdminCount(tx: FirebaseFirestore.Transaction): Promise<number> {
  const snapshot = await tx.get(
    members().where("role", "==", "admin").where("active", "==", true).limit(2),
  );
  return snapshot.size;
}

// ── Membres (@medere.fr) ──────────────────────────────────────────────────────

/** Ajoute un membre actif. Adresse normalisée, domaine `medere.fr` imposé. */
export async function addMember(
  rawEmail: string,
  role: TeamRole,
  ctx: AdminContext,
): Promise<AdminResult> {
  const email = normalizeEmail(rawEmail);
  const subject = subjectKeyFor(rawEmail, ctx.pepper);
  if (email === null || subject === null || !isTeamEmail(email)) {
    return refuse("invalid_email", "add_member", ctx);
  }
  const ref = members().doc(subject);
  const payload: AuditPayload = { actor: ctx.actor, subject, role };
  // Purge préalable seulement si l'adresse n'a pas d'accès : jamais les sessions d'un membre existant.
  const before = (await ref.get()).exists
    ? null
    : await purgeBefore("member.added", payload, ctx, subject);
  try {
    await ref.create({
      email,
      role,
      active: true,
      createdBy: ctx.actor,
      createdAt: ctx.now,
      updatedBy: ctx.actor,
      updatedAt: ctx.now,
    });
  } catch (error) {
    if (isAlreadyExists(error)) return refuse("exists", "add_member", ctx, subject, before);
    throw error;
  }
  // Purge, activation, purge : la seconde ferme la course avec une connexion en vol.
  await revokeTraced("member.added", payload, ctx, subject, { before });
  return { ok: true };
}

/**
 * Change le rôle d'un membre. Jamais le sien (`self`) ; jamais le dernier admin actif
 * (`last_admin`), contrôlé en transaction : deux rétrogradations simultanées sont sérialisées.
 */
export async function setMemberRole(
  subject: string,
  role: TeamRole,
  ctx: AdminContext,
): Promise<AdminResult> {
  if (subject === ctx.actor) return refuse("self", "set_role", ctx, subject);
  const ref = members().doc(subject);
  const outcome = await getDb().runTransaction(
    async (tx): Promise<AdminRefusal | { previousRole: string }> => {
      const data = (await tx.get(ref)).data();
      if (data === undefined) return "not_found";
      if (
        data.role === "admin" &&
        data.active === true &&
        role !== "admin" &&
        (await activeAdminCount(tx)) <= 1
      ) {
        return "last_admin";
      }
      tx.update(ref, { role, updatedBy: ctx.actor, updatedAt: ctx.now });
      return { previousRole: String(data.role) };
    },
  );
  if (typeof outcome === "string") return refuse(outcome, "set_role", ctx, subject);
  await audit(
    "member.role_changed",
    { actor: ctx.actor, subject, role, previousRole: outcome.previousRole },
    ctx.now,
  );
  return { ok: true };
}

/**
 * Désactive ou réactive un membre. Désactivation : jamais soi-même, jamais le dernier admin
 * actif (transaction), puis toutes ses sessions révoquées. Réactivation : purge, activation,
 * purge — une session antérieure ne redevient jamais valide. Aucune session n'est créée.
 */
export async function setMemberActive(
  subject: string,
  active: boolean,
  ctx: AdminContext,
): Promise<AdminResult> {
  if (subject === ctx.actor) return refuse("self", "set_active", ctx, subject);
  const ref = members().doc(subject);
  const event = active ? "member.reactivated" : "member.deactivated";
  const payload: AuditPayload = { actor: ctx.actor, subject };
  // Purge préalable seulement d'un membre existant et inactif (jamais absent ni actif).
  const before =
    active && (await ref.get()).data()?.active === false
      ? await purgeBefore(event, payload, ctx, subject)
      : null;
  const outcome = await getDb().runTransaction(async (tx): Promise<AdminRefusal | "ok"> => {
    const data = (await tx.get(ref)).data();
    if (data === undefined) return "not_found";
    // Réactiver un membre déjà actif : refus, aucune purge de ses sessions légitimes.
    if (active && data.active === true) return "exists";
    if (
      !active &&
      data.role === "admin" &&
      data.active === true &&
      (await activeAdminCount(tx)) <= 1
    ) {
      return "last_admin";
    }
    tx.update(ref, { active, updatedBy: ctx.actor, updatedAt: ctx.now });
    return "ok";
  });
  if (outcome !== "ok") return refuse(outcome, "set_active", ctx, subject, before);
  await revokeTraced(event, payload, ctx, subject, { before });
  return { ok: true };
}

/** Supprime un membre **déjà inactif** (droit à l'effacement) ; jamais soi-même. */
export async function deleteMember(subject: string, ctx: AdminContext): Promise<AdminResult> {
  if (subject === ctx.actor) return refuse("self", "delete_member", ctx, subject);
  return deleteInactive(
    members().doc(subject),
    (data) => data.active === false,
    subject,
    "delete_member",
    "member.deleted",
    ctx,
  );
}

// ── Invités (@novetude.com) ───────────────────────────────────────────────────

/** Invite (ou ré-invite un invité révoqué). Adresse normalisée, domaine `novetude.com` imposé. */
export async function inviteGuest(rawEmail: string, ctx: AdminContext): Promise<AdminResult> {
  const email = normalizeEmail(rawEmail);
  const subject = subjectKeyFor(rawEmail, ctx.pepper);
  if (email === null || subject === null || !isGuestEmail(email)) {
    return refuse("invalid_email", "invite_guest", ctx);
  }
  const ref = guests().doc(subject);
  const current = (await ref.get()).data();
  const event = current === undefined ? "guest.added" : "guest.reactivated";
  const payload: AuditPayload = { actor: ctx.actor, subject };
  // Purge préalable si l'invité est absent ou révoqué ; jamais celles d'un invité actif.
  const before =
    current?.status === "active" ? null : await purgeBefore(event, payload, ctx, subject);
  const outcome = await getDb().runTransaction(
    async (tx): Promise<"exists" | "added" | "reactivated"> => {
      const data = (await tx.get(ref)).data();
      if (data === undefined) {
        tx.create(ref, {
          email,
          status: "active",
          addedBy: ctx.actor,
          addedAt: ctx.now,
          updatedBy: ctx.actor,
          updatedAt: ctx.now,
        });
        return "added";
      }
      if (data.status === "active") return "exists";
      tx.update(ref, { status: "active", updatedBy: ctx.actor, updatedAt: ctx.now });
      return "reactivated";
    },
  );
  if (outcome === "exists") return refuse("exists", "invite_guest", ctx, subject, before);
  await revokeTraced(
    outcome === "added" ? "guest.added" : "guest.reactivated",
    payload,
    ctx,
    subject,
    {
      before,
    },
  );
  return { ok: true };
}

/**
 * Ré-invite un invité révoqué désigné par son empreinte (l'adresse ne circule plus après la
 * liste). Statut `active`, sessions antérieures purgées, aucune session créée.
 */
export async function reinviteGuest(subject: string, ctx: AdminContext): Promise<AdminResult> {
  const ref = guests().doc(subject);
  const payload: AuditPayload = { actor: ctx.actor, subject };
  // Purge préalable seulement d'un invité existant et non actif : une empreinte inconnue (même
  // celle d'un membre) → not_found sans aucun effet.
  const current = (await ref.get()).data();
  const before =
    current !== undefined && current.status !== "active"
      ? await purgeBefore("guest.reactivated", payload, ctx, subject)
      : null;
  const outcome = await getDb().runTransaction(async (tx): Promise<AdminRefusal | "ok"> => {
    const data = (await tx.get(ref)).data();
    if (data === undefined) return "not_found";
    if (data.status === "active") return "exists";
    tx.update(ref, { status: "active", updatedBy: ctx.actor, updatedAt: ctx.now });
    return "ok";
  });
  if (outcome !== "ok") return refuse(outcome, "reinvite_guest", ctx, subject, before);
  await revokeTraced("guest.reactivated", payload, ctx, subject, { before });
  return { ok: true };
}

/** Révoque un invité : statut `revoked`, toutes ses sessions et son code en cours supprimés. */
export async function revokeGuest(subject: string, ctx: AdminContext): Promise<AdminResult> {
  const ref = guests().doc(subject);
  const found = await getDb().runTransaction(async (tx) => {
    if (!(await tx.get(ref)).exists) return false;
    tx.update(ref, { status: "revoked", updatedBy: ctx.actor, updatedAt: ctx.now });
    return true;
  });
  if (!found) return refuse("not_found", "revoke_guest", ctx, subject);
  await revokeTraced("guest.revoked", { actor: ctx.actor, subject }, ctx, subject, {
    cleanup: async () => {
      await getDb().collection(COLLECTIONS.otp).doc(subject).delete();
    },
  });
  return { ok: true };
}

/** Supprime un invité **déjà révoqué** (droit à l'effacement), avec tout code restant. */
export async function deleteGuest(subject: string, ctx: AdminContext): Promise<AdminResult> {
  return deleteInactive(
    guests().doc(subject),
    (data) => data.status === "revoked",
    subject,
    "delete_guest",
    "guest.deleted",
    ctx,
    async () => {
      await getDb().collection(COLLECTIONS.otp).doc(subject).delete();
    },
  );
}

// ── Commun ───────────────────────────────────────────────────────────────────

/** Ferme toutes les sessions d'un membre ou d'un invité sans le désactiver (ordinateur perdu). */
export async function revokeSubjectSessions(
  kind: "member" | "guest",
  subject: string,
  ctx: AdminContext,
): Promise<AdminResult> {
  const collection = kind === "member" ? members() : guests();
  if (!(await collection.doc(subject).get()).exists) {
    return refuse("not_found", "revoke_sessions", ctx, subject);
  }
  await revokeTraced("sessions.revoked", { actor: ctx.actor, subject }, ctx, subject);
  return { ok: true };
}

type SessionStats = { activeSessions: number; lastSeenAt: Date | null };

function sessionStats(docs: DocumentData[], now: Date): Map<string, SessionStats> {
  const stats = new Map<string, SessionStats>();
  for (const data of docs) {
    if (
      typeof data.subjectKey !== "string" ||
      !(data.createdAt instanceof Timestamp) ||
      !(data.expiresAt instanceof Timestamp) ||
      !(data.lastSeenAt instanceof Timestamp)
    ) {
      continue;
    }
    // Même règle que getSession : échéance effective plafonnée à createdAt + 90 j.
    const deadline = Math.min(
      data.expiresAt.toMillis(),
      data.createdAt.toMillis() + SESSION_ABSOLUTE_MS,
    );
    if (now.getTime() >= deadline) continue;
    const current = stats.get(data.subjectKey) ?? { activeSessions: 0, lastSeenAt: null };
    const seen = data.lastSeenAt.toDate();
    stats.set(data.subjectKey, {
      activeSessions: current.activeSessions + 1,
      lastSeenAt:
        current.lastSeenAt === null || seen > current.lastSeenAt ? seen : current.lastSeenAt,
    });
  }
  return stats;
}

/**
 * Liste de l'écran d'administration : lectures bornées à `LIST_LIMIT` (une de plus pour
 * détecter la troncature, qui est signalée et jamais silencieuse).
 */
export async function listAccess(now: Date): Promise<AccessList> {
  const [memberSnap, guestSnap, sessionSnap] = await Promise.all([
    members()
      .orderBy("email")
      .limit(LIST_LIMIT + 1)
      .get(),
    guests()
      .orderBy("email")
      .limit(LIST_LIMIT + 1)
      .get(),
    getDb()
      .collection(COLLECTIONS.sessions)
      .limit(LIST_LIMIT + 1)
      .get(),
  ]);
  const stats = sessionStats(
    sessionSnap.docs.slice(0, LIST_LIMIT).map((doc) => doc.data()),
    now,
  );
  const statsOf = (subjectKey: string): SessionStats =>
    stats.get(subjectKey) ?? { activeSessions: 0, lastSeenAt: null };

  return {
    members: memberSnap.docs.slice(0, LIST_LIMIT).map((doc) => {
      const data = doc.data();
      return {
        subjectKey: doc.id,
        email: String(data.email),
        role: String(data.role),
        active: data.active === true,
        ...statsOf(doc.id),
      };
    }),
    guests: guestSnap.docs.slice(0, LIST_LIMIT).map((doc) => {
      const data = doc.data();
      return {
        subjectKey: doc.id,
        email: String(data.email),
        status: String(data.status),
        ...statsOf(doc.id),
      };
    }),
    truncated: {
      members: memberSnap.size > LIST_LIMIT,
      guests: guestSnap.size > LIST_LIMIT,
      sessions: sessionSnap.size > LIST_LIMIT,
    },
  };
}
