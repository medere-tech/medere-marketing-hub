import path from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Fichiers couverts uniquement par les tests sur émulateur (`npm run test:emulator`,
 * seuil 100 % dans vitest.config.emulator.mts) : exclus de la couverture unitaire.
 */
const EMULATOR_COVERED = [
  "src/lib/auth/session.ts",
  "src/lib/auth/otp.ts",
  "src/lib/auth/google.ts",
  "src/lib/auth/access.ts",
  "src/lib/admin/access.ts",
  "src/lib/audit/log.ts",
];

/**
 * Configuration Vitest par défaut : tests unitaires sans émulateur.
 * Utilisée par `npm test`, `npm run test:coverage` et le hook pre-push.
 *
 * - `pool: "threads"` et `maxWorkers: 2` : sous Windows avec Defender en
 *   temps réel, le pool `forks` et un trop grand nombre de workers font
 *   échouer des workers au démarrage (constat sur `medere-prospection`).
 * - Les tests des règles Firestore (`test/rules/`) tournent via
 *   `npm run test:rules`, et les tests `*.emulator.test.ts` via
 *   `npm run test:emulator`, chacun avec sa propre configuration.
 * - `server-only` lève une erreur hors du contexte serveur React : en test
 *   uniquement, on le résout vers le fichier vide fourni par le paquet. Le
 *   build Next garde la protection (import interdit depuis le client).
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
    maxWorkers: 2,
    include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
    exclude: [
      "test/rules/**",
      "test/**/*.emulator.test.ts",
      "tests/e2e/**",
      "node_modules/**",
      ".next/**",
    ],
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "lcov"],
      include: ["src/lib/**/*.ts", "src/app/api/**/*.ts"],
      exclude: EMULATOR_COVERED,
      thresholds: {
        "src/lib/**/*.ts": {
          lines: 80,
          functions: 80,
          branches: 80,
          statements: 80,
        },
        "src/lib/security/**/*.ts": {
          lines: 100,
          functions: 100,
          branches: 100,
          statements: 100,
        },
        "src/lib/auth/**/*.ts": {
          lines: 100,
          functions: 100,
          branches: 100,
          statements: 100,
        },
        "src/lib/audit/**/*.ts": {
          lines: 100,
          functions: 100,
          branches: 100,
          statements: 100,
        },
        "src/lib/email/**/*.ts": {
          lines: 100,
          functions: 100,
          branches: 100,
          statements: 100,
        },
        "src/lib/http/**/*.ts": {
          lines: 100,
          functions: 100,
          branches: 100,
          statements: 100,
        },
        "src/lib/admin/**/*.ts": {
          lines: 100,
          functions: 100,
          branches: 100,
          statements: 100,
        },
        "src/app/api/admin/**/*.ts": {
          lines: 100,
          functions: 100,
          branches: 100,
          statements: 100,
        },
        "src/app/api/auth/logout/**/*.ts": {
          lines: 100,
          functions: 100,
          branches: 100,
          statements: 100,
        },
        "src/app/api/auth/google/**/*.ts": {
          lines: 100,
          functions: 100,
          branches: 100,
          statements: 100,
        },
        "src/app/api/auth/otp/**/*.ts": {
          lines: 100,
          functions: 100,
          branches: 100,
          statements: 100,
        },
      },
    },
  },
});
