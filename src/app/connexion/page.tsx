import type { Metadata } from "next";
import { redirect } from "next/navigation";

import { getOptionalSession } from "@/lib/auth/require";
import { getEnv } from "@/lib/security/env";

import { GoogleSignIn } from "./google-sign-in";
import { GuestSignIn } from "./guest-sign-in";
import styles from "./page.module.css";

export const metadata: Metadata = {
  title: "Connexion — Médéré Marketing Hub",
  robots: { index: false, follow: false },
};

/** Lit l'environnement à chaque requête (et, en T13, le nonce CSP) : jamais pré-rendue. */
export const dynamic = "force-dynamic";

/**
 * Page de connexion définitive : bouton Google (T10) et formulaire « Invité Novétude » (T11) ;
 * S4 l'habille avec les variables de style partagées. Déjà connecté → `/`.
 */
export default async function ConnexionPage() {
  if ((await getOptionalSession()) !== null) redirect("/");
  const { GOOGLE_CLIENT_ID } = getEnv();
  return (
    <main className={styles.page} aria-labelledby="titre-connexion">
      <h1 id="titre-connexion" className={styles.title}>
        Connexion — Médéré Marketing Hub
      </h1>

      <section className={styles.section} aria-labelledby="titre-equipe">
        <h2 id="titre-equipe" className={styles.sectionTitle}>
          Équipe Médéré
        </h2>
        <p className={styles.help}>Connectez-vous avec votre compte Google Médéré.</p>
        <GoogleSignIn clientId={GOOGLE_CLIENT_ID} />
        <noscript>
          <p className={styles.help}>La connexion avec Google nécessite JavaScript.</p>
        </noscript>
      </section>

      <section className={styles.section} aria-labelledby="titre-invite">
        <h2 id="titre-invite" className={styles.sectionTitle}>
          Invité Novétude
        </h2>
        <p className={styles.help}>
          Saisissez votre adresse : si elle est autorisée, vous recevrez un code à 6 chiffres.
        </p>
        <GuestSignIn />
      </section>
    </main>
  );
}
