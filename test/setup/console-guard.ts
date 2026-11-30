import { afterEach, beforeEach } from "vitest";

/**
 * Garde globale : un test qui provoque un `console.error` ou un `console.warn` qu'il n'a pas
 * explicitement intercepté (`vi.spyOn(console, "error").mockImplementation(...)`) échoue. Un test
 * ne peut donc plus passer en traversant une branche d'erreur sans l'affirmer.
 *
 * Mécanisme : la méthode est remplacée par un enregistreur, indépendant de `vi.restoreAllMocks()`.
 * Un test qui intercepte la méthode remplace l'enregistreur, qui n'est alors jamais appelé.
 */
const METHODS = ["error", "warn"] as const;
type Method = (typeof METHODS)[number];

const originals = new Map<Method, (...args: unknown[]) => void>();
let unexpected: string[] = [];

beforeEach(() => {
  unexpected = [];
  for (const method of METHODS) {
    originals.set(method, console[method]);
    console[method] = (...args: unknown[]) => {
      unexpected.push(`console.${method}(${args.map(String).join(", ")})`);
    };
  }
});

afterEach(() => {
  for (const method of METHODS) {
    const original = originals.get(method);
    if (original) console[method] = original;
  }
  if (unexpected.length > 0) {
    const calls = unexpected.join(" ; ");
    unexpected = [];
    throw new Error(`Sortie console non attendue par le test : ${calls}`);
  }
});
