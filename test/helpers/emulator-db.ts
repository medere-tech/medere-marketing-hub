import { deleteApp, initializeApp } from "firebase-admin/app";
import { type Firestore, getFirestore } from "firebase-admin/firestore";

/** Projet de démonstration : l'émulateur n'atteint jamais un vrai projet Firebase. */
export const EMULATOR_PROJECT_ID = "demo-medere-marketing-hub";

/**
 * Refuse toute cible autre que l'émulateur, AVANT le moindre appel réseau :
 * `FIRESTORE_EMULATOR_HOST` doit être défini (il l'est par
 * `firebase emulators:exec`) et l'identifiant de projet doit commencer par `demo-`.
 */
export function assertEmulatorTarget(
  env: Record<string, string | undefined>,
  projectId: string,
): void {
  if (!env.FIRESTORE_EMULATOR_HOST) {
    throw new Error(
      "FIRESTORE_EMULATOR_HOST absent : ces tests ne tournent que sur l'émulateur (npm run test:emulator).",
    );
  }
  if (!projectId.startsWith("demo-")) {
    throw new Error("Projet refusé : seul un projet de démonstration (demo-*) est autorisé.");
  }
}

/**
 * Firestore Admin branchée sur l'émulateur, sans aucun identifiant.
 * Application nommée : n'interfère jamais avec l'application par défaut.
 */
export function createEmulatorDb(
  env: Record<string, string | undefined> = process.env,
  projectId: string = EMULATOR_PROJECT_ID,
): { db: Firestore; close: () => Promise<void> } {
  assertEmulatorTarget(env, projectId);
  const app = initializeApp({ projectId }, `emulator-tests-${projectId}`);
  return { db: getFirestore(app), close: () => deleteApp(app) };
}
