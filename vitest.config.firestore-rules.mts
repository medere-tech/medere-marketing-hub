import path from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Tests des règles Firestore (`npm run test:rules`).
 *
 * Ils tournent UNIQUEMENT contre l'émulateur, lancé par
 * `firebase emulators:exec --project demo-medere-marketing-hub` : un
 * identifiant `demo-*` empêche tout appel vers un vrai projet Firebase.
 * Un seul worker : les tests partagent l'état de l'émulateur.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(rootDir, "src"),
    },
  },
  test: {
    environment: "node",
    pool: "threads",
    maxWorkers: 1,
    include: ["test/rules/**/*.test.ts"],
    testTimeout: 15_000,
    hookTimeout: 30_000,
  },
});
