import path from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Tests d'intégration Admin SDK sur l'émulateur Firestore (`npm run test:emulator`).
 *
 * - Fichiers `*.emulator.test.ts` uniquement ; exclus de `npm test`.
 * - Lancés UNIQUEMENT par `firebase emulators:exec --project demo-medere-marketing-hub`,
 *   qui définit FIRESTORE_EMULATOR_HOST (port fixé dans firebase.json). La fabrique
 *   `test/helpers/emulator-db.ts` refuse de démarrer sans lui ou hors projet `demo-*`.
 * - Un seul worker : les tests partagent l'état de l'émulateur.
 * - Couverture propre : les fichiers listés ici sont exclus de `npm run test:coverage`
 *   (voir EMULATOR_COVERED dans vitest.config.mts) et couverts à 100 % ici.
 */
export default defineConfig({
  resolve: {
    alias: {
      "@": path.resolve(rootDir, "src"),
      "server-only": path.resolve(rootDir, "node_modules/server-only/empty.js"),
    },
  },
  test: {
    setupFiles: ["test/setup/console-guard.ts"],
    environment: "node",
    pool: "threads",
    maxWorkers: 1,
    include: ["test/**/*.emulator.test.ts"],
    testTimeout: 15_000,
    hookTimeout: 30_000,
    coverage: {
      enabled: true,
      provider: "v8",
      reporter: ["text"],
      reportsDirectory: "coverage/emulator",
      include: [
        "src/lib/auth/session.ts",
        "src/lib/auth/otp.ts",
        "src/lib/auth/google.ts",
        "src/lib/auth/access.ts",
        "src/lib/admin/access.ts",
        "src/lib/audit/log.ts",
      ],
      thresholds: {
        lines: 100,
        functions: 100,
        branches: 100,
        statements: 100,
      },
    },
  },
});
