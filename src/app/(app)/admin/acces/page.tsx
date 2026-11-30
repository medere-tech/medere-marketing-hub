import type { Metadata } from "next";
import Link from "next/link";

import { type AccessList, listAccess } from "@/lib/admin/access";
import { truncationWarnings } from "@/lib/admin/admin-flow";
import { requireSession } from "@/lib/auth/require";

import { AccessAdmin, type AccessRow } from "./access-admin";
import styles from "./page.module.css";

export const metadata: Metadata = {
  title: "Gestion des accès — Médéré Marketing Hub",
  robots: { index: false, follow: false },
};

/** Liste relue à chaque requête : jamais pré-rendue. */
export const dynamic = "force-dynamic";

const DATE_FORMAT = new Intl.DateTimeFormat("fr-FR", {
  dateStyle: "short",
  timeStyle: "short",
  timeZone: "Europe/Paris",
});

const ROLE_LABELS: Record<string, string> = {
  admin: "administrateur",
  editor: "éditeur",
  viewer: "lecteur",
};

function lastSeen(date: Date | null): string {
  return date === null ? "—" : DATE_FORMAT.format(date);
}

/**
 * Administration des accès, réservée à l'action `manageAccess` (admin) : un autre rôle reçoit
 * `notFound()`. Chaque route appelée par l'écran refait le contrôle (`requireApiSession`).
 * Aucune donnée métier.
 */
export default async function AdminAccessPage() {
  const { session } = await requireSession("manageAccess");
  let list: AccessList | null = null;
  try {
    list = await listAccess(new Date());
  } catch {
    console.error("Erreur de lecture des accès.");
  }

  const members: AccessRow[] = (list?.members ?? []).map((entry) => ({
    subjectKey: entry.subjectKey,
    email: entry.email,
    role: entry.role,
    roleLabel: ROLE_LABELS[entry.role] ?? entry.role,
    active: entry.active,
    statusLabel: entry.active ? "actif" : "désactivé",
    activeSessions: entry.activeSessions,
    lastSeenLabel: lastSeen(entry.lastSeenAt),
    self: entry.subjectKey === session.subjectKey,
  }));
  const guests: AccessRow[] = (list?.guests ?? []).map((entry) => ({
    subjectKey: entry.subjectKey,
    email: entry.email,
    role: "guest",
    roleLabel: "invité",
    active: entry.status === "active",
    statusLabel: entry.status === "active" ? "actif" : "révoqué",
    activeSessions: entry.activeSessions,
    lastSeenLabel: lastSeen(entry.lastSeenAt),
    self: false,
  }));

  return (
    <main className={styles.page} aria-labelledby="titre-acces">
      <h1 id="titre-acces">Gestion des accès</h1>
      <p>
        <Link href="/">Retour à l&apos;accueil</Link>
      </p>
      {list === null ? (
        <p role="alert">La liste des accès est momentanément indisponible. Rechargez la page.</p>
      ) : (
        <AccessAdmin
          members={members}
          guests={guests}
          warnings={truncationWarnings(list.truncated)}
        />
      )}
    </main>
  );
}
