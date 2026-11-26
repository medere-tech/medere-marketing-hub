import { readFileSync } from "node:fs";
import path from "node:path";

import {
  assertFails,
  initializeTestEnvironment,
  type RulesTestContext,
  type RulesTestEnvironment,
} from "@firebase/rules-unit-testing";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

import { COLLECTIONS } from "@/lib/firestore/collections";

/** Projet de démonstration : l'émulateur n'atteint jamais un vrai projet Firebase. */
const PROJECT_ID = "demo-medere-marketing-hub";

type ClientDb = ReturnType<RulesTestContext["firestore"]>;

let testEnv: RulesTestEnvironment;

beforeAll(async () => {
  testEnv = await initializeTestEnvironment({
    projectId: PROJECT_ID,
    firestore: { rules: readFileSync(path.resolve("firestore.rules"), "utf8") },
  });
  // Un document existe dans chaque collection : lecture, mise à jour et suppression
  // portent sur une cible réelle (règles contournées pour l'amorçage uniquement).
  await testEnv.withSecurityRulesDisabled(async (context) => {
    const db = context.firestore();
    for (const name of Object.values(COLLECTIONS)) {
      await db.collection(name).doc("existant").set({ champ: "valeur" });
    }
  });
});

afterAll(async () => {
  await testEnv.cleanup();
});

describe("garde-fou", () => {
  it("l'identifiant de projet est un projet de démonstration", () => {
    expect(PROJECT_ID.startsWith("demo-")).toBe(true);
  });
});

const clients: Array<[string, () => ClientDb]> = [
  ["non authentifié", () => testEnv.unauthenticatedContext().firestore()],
  ["authentifié", () => testEnv.authenticatedContext("utilisateur-test").firestore()],
  [
    "authentifié @medere.fr vérifié",
    () =>
      testEnv
        .authenticatedContext("membre-test", {
          email: "membre@medere.fr",
          email_verified: true,
        })
        .firestore(),
  ],
];

for (const [label, getClient] of clients) {
  describe(`client ${label}`, () => {
    for (const name of Object.values(COLLECTIONS)) {
      describe(name, () => {
        it("lecture d'un document refusée", async () => {
          await assertFails(getClient().collection(name).doc("existant").get());
        });

        it("liste de la collection refusée", async () => {
          await assertFails(getClient().collection(name).get());
        });

        it("création refusée", async () => {
          await assertFails(getClient().collection(name).doc("nouveau").set({ champ: "x" }));
        });

        it("mise à jour refusée", async () => {
          await assertFails(getClient().collection(name).doc("existant").update({ champ: "y" }));
        });

        it("suppression refusée", async () => {
          await assertFails(getClient().collection(name).doc("existant").delete());
        });
      });
    }
  });
}
