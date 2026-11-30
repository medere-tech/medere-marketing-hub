"use client";

import Script from "next/script";
import { useCallback, useRef, useState } from "react";

import {
  GIS_SCRIPT_URL,
  readGis,
  SIGN_IN_MESSAGES,
  startGoogleSignIn,
} from "@/lib/auth/google-sign-in-flow";

import styles from "./page.module.css";

/**
 * Bouton « Se connecter avec Google ». Aucune logique propre : tout est dans
 * `@/lib/auth/google-sign-in-flow` (testé à 100 %). Le nonce CSP du script sera ajouté en T13.
 */
export function GoogleSignIn({ clientId }: { clientId: string }) {
  const buttonRef = useRef<HTMLDivElement>(null);
  const [status, setStatus] = useState("");
  const [error, setError] = useState("");

  const start = useCallback(() => {
    if (buttonRef.current === null) return;
    void startGoogleSignIn({
      clientId,
      element: buttonRef.current,
      gis: readGis(window),
      deps: { fetch: window.fetch.bind(window), navigate: (url) => window.location.assign(url) },
      onStatus: setStatus,
      onError: setError,
    });
  }, [clientId]);

  return (
    <div className={styles.google}>
      <Script
        src={GIS_SCRIPT_URL}
        strategy="afterInteractive"
        onReady={start}
        onError={() => setError(SIGN_IN_MESSAGES.unavailable)}
      />
      <div ref={buttonRef} className={styles.googleButton} />
      <p role="status" aria-live="polite" className={styles.status}>
        {status}
      </p>
      <p role="alert" className={styles.error}>
        {error}
      </p>
    </div>
  );
}
