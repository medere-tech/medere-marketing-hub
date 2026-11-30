import type { Metadata } from "next";
import Link from "next/link";

import { can, type Role } from "@/lib/auth/policy";
import { requireSession } from "@/lib/auth/require";

import styles from "./page.module.css";

export const metadata: Metadata = {
  title: "Médéré Marketing Hub",
  robots: { index: false, follow: false },
};

/** Session relue à chaque requête : jamais pré-rendue. */
export const dynamic = "force-dynamic";

const ROLE_LABELS: Record<Role, string> = {
  admin: "administrateur",
  editor: "éditeur",
  viewer: "lecteur",
  guest: "invité",
};

const DATE_FORMAT = new Intl.DateTimeFormat("fr-FR", {
  dateStyle: "long",
  timeStyle: "short",
  timeZone: "Europe/Paris",
});

/**
 * Accueil provisoire protégé (la vraie interface arrive en S4) : identité, rôle, échéance
 * absolue de la session et déconnexion. Aucune donnée métier.
 */
export default async function HomePage() {
  const { session, role, email } = await requireSession("read");
  const deadline = DATE_FORMAT.format(session.absoluteExpiresAt);
  return (
    <main className={styles.page} aria-labelledby="titre-accueil">
      <h1 id="titre-accueil">Médéré Marketing Hub</h1>
      <p>
        Connecté en tant que <strong>{email}</strong> — rôle {ROLE_LABELS[role]}.
      </p>
      <p>
        {session.subjectType === "member"
          ? `Session valable au plus tard jusqu'au ${deadline} (puis reconnexion obligatoire).`
          : `Accès invité valable jusqu'au ${deadline}.`}
      </p>
      <p>Les tableaux de bord arrivent dans un prochain sprint.</p>
      {can(role, "manageAccess") && (
        <p>
          <Link href="/admin/acces">Gérer les accès</Link>
        </p>
      )}
      <form method="post" action="/api/auth/logout">
        <button type="submit" className={styles.button}>
          Se déconnecter
        </button>
      </form>
    </main>
  );
}
