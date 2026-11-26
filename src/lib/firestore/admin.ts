import "server-only";

import { cert, getApps, initializeApp } from "firebase-admin/app";
import { type Firestore, getFirestore } from "firebase-admin/firestore";

import { getEnv } from "@/lib/security/env";

let db: Firestore | undefined;

/**
 * Firestore via l'Admin SDK (serveur uniquement, singleton).
 * Réutilise uniquement l'application "[DEFAULT]" déjà initialisée (rechargement à
 * chaud de Next en dev) ; une application nommée n'est jamais réutilisée.
 */
export function getDb(): Firestore {
  if (db) return db;
  const app =
    getApps().find((existing) => existing.name === "[DEFAULT]") ??
    (() => {
      const env = getEnv();
      return initializeApp({
        credential: cert({
          projectId: env.FIREBASE_PROJECT_ID,
          clientEmail: env.FIREBASE_CLIENT_EMAIL,
          privateKey: env.FIREBASE_PRIVATE_KEY,
        }),
        projectId: env.FIREBASE_PROJECT_ID,
      });
    })();
  db = getFirestore(app);
  return db;
}
