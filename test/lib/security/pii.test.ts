import { describe, expect, it } from "vitest";

import { hmacHex } from "@/lib/security/crypto";
import { hashPii, normalizeEmail, redact, subjectKeyFor } from "@/lib/security/pii";

describe("normalizeEmail", () => {
  it("trim + minuscules", () => {
    expect(normalizeEmail(" Prenom.Nom@MEDERE.fr ")).toBe("prenom.nom@medere.fr");
  });

  it("normalise en NFC (é décomposé → é composé)", () => {
    const decomposed = "rémi@medere.fr";
    const result = normalizeEmail(decomposed);
    expect(result).toBe("rémi@medere.fr");
    expect(result).toBe(result?.normalize("NFC"));
  });

  it("conserve un +alias tel quel (pas de réécriture)", () => {
    expect(normalizeEmail("X+Test@Novetude.com")).toBe("x+test@novetude.com");
  });

  it("plusieurs @ → null", () => {
    expect(normalizeEmail("a@b@c")).toBeNull();
    expect(normalizeEmail("x@medere.fr@evil.io")).toBeNull();
  });

  it("partie locale ou domaine vide → null", () => {
    expect(normalizeEmail("@medere.fr")).toBeNull();
    expect(normalizeEmail("x@")).toBeNull();
    expect(normalizeEmail(" @ ")).toBeNull();
  });

  it("aucun @ → null", () => {
    expect(normalizeEmail("dethie.medere.fr")).toBeNull();
  });

  it("caractère de contrôle → null", () => {
    expect(normalizeEmail("prenom.nom\u0000@medere.fr")).toBeNull();
    expect(normalizeEmail("prenom.nom@medere.fr\r\nBcc: x@evil.io")).toBeNull();
    expect(normalizeEmail("prenom.nom@mede\u007fre.fr")).toBeNull();
    expect(normalizeEmail("prenom.nom@mede\u0085re.fr")).toBeNull();
  });
});

describe("hashPii", () => {
  it("vaut hmacHex(pepper, valeur)", () => {
    const pepper = "p".repeat(32);
    expect(hashPii("prenom.nom@medere.fr", pepper)).toBe(hmacHex(pepper, "prenom.nom@medere.fr"));
  });

  it("ne contient pas la valeur en clair et dépend du pepper", () => {
    const hash = hashPii("prenom.nom@medere.fr", "p".repeat(32));
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hash).not.toBe(hashPii("prenom.nom@medere.fr", "q".repeat(32)));
  });
});

describe("redact", () => {
  it("masque toutes les occurrences de chaque secret", () => {
    const text = "token=abc123 retry token=abc123 key=re_xyz";
    expect(redact(text, ["abc123", "re_xyz"])).toBe("token=*** retry token=*** key=***");
  });

  it("laisse le texte intact sans secret", () => {
    expect(redact("rien à masquer", [])).toBe("rien à masquer");
  });

  it("ignore un secret vide (n'insère pas *** partout)", () => {
    expect(redact("texte", [""])).toBe("texte");
  });

  it("masque le secret le plus long d'abord (aucun fragment ne fuit)", () => {
    expect(redact("cle=abcdef", ["abc", "abcdef"])).toBe("cle=***");
  });
});

describe("subjectKeyFor", () => {
  const pepper = "p".repeat(32);

  it("= hashPii(normalizeEmail(x), pepper)", () => {
    expect(subjectKeyFor("prenom.nom@example.invalid", pepper)).toBe(
      hashPii("prenom.nom@example.invalid", pepper),
    );
  });

  it("casse et espaces → même clé", () => {
    expect(subjectKeyFor("  Prenom.Nom@EXAMPLE.invalid ", pepper)).toBe(
      subjectKeyFor("prenom.nom@example.invalid", pepper),
    );
  });

  it("adresse refusée par normalizeEmail → null", () => {
    expect(subjectKeyFor("a@b@c", pepper)).toBeNull();
    expect(subjectKeyFor("", pepper)).toBeNull();
  });

  it("poivre différent → clé différente ; empreinte hexadécimale de 64 caractères", () => {
    const key = subjectKeyFor("prenom.nom@example.invalid", pepper);
    expect(key).toMatch(/^[0-9a-f]{64}$/);
    expect(key).not.toBe(subjectKeyFor("prenom.nom@example.invalid", "q".repeat(32)));
  });
});
