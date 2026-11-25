import path from "node:path";
import { fileURLToPath } from "node:url";

import { defineConfig } from "vitest/config";

const rootDir = path.dirname(fileURLToPath(import.meta.url));

/**
 * Configuration Vitest par défaut : tests unitaires sans émulateur.
 * Utilisée par `npm test`, `npm run test:coverage` et le hook pre-push.
 *
 * - `pool: "threads"` et `maxWorkers: 2` : sous Windows avec Defender en
 *   temps réel, le pool `forks` et un trop grand nombre de workers font
 *   échouer des workers au démarrage (constat sur `medere-prospection`).
 * - Les tests des règles Firestore (`test/rules/`) tournent via
 *   `npm run test:rules`, avec leur propre configuration.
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
    environment: "node",
    pool: "threads",
    maxWorkers: 2,
    include: ["test/**/*.test.ts", "test/**/*.test.tsx"],
    exclude: ["test/rules/**", "tests/e2e/**", "node_modules/**", ".next/**"],
    coverage: {
      provider: "v8",
      reporter: ["text", "html", "lcov"],
      include: ["src/lib/**/*.ts"],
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
      },
    },
  },
});
