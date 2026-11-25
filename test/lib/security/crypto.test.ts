import { createHash, createHmac } from "node:crypto";

import { describe, expect, it } from "vitest";

import {
  generateOtp,
  generateToken,
  hmacHex,
  safeEqualHex,
  sha256Hex,
} from "@/lib/security/crypto";

describe("generateToken", () => {
  it("renvoie 32 octets en base64url (43 caractères, alphabet sûr pour URL et cookie)", () => {
    const token = generateToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, "base64url")).toHaveLength(32);
  });

  it("ne renvoie jamais deux fois le même jeton", () => {
    const tokens = new Set(Array.from({ length: 1000 }, () => generateToken()));
    expect(tokens.size).toBe(1000);
  });
});

describe("sha256Hex", () => {
  it("renvoie le SHA-256 hexadécimal (vecteur connu)", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("concorde avec node:crypto sur une chaîne accentuée", () => {
    expect(sha256Hex("Médéré")).toBe(createHash("sha256").update("Médéré").digest("hex"));
  });
});

describe("hmacHex", () => {
  it("renvoie le HMAC-SHA256 hexadécimal (vecteur RFC 4231, cas 2)", () => {
    expect(hmacHex("Jefe", "what do ya want for nothing?")).toBe(
      "5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843",
    );
  });

  it("dépend du secret", () => {
    expect(hmacHex("secret-a", "valeur")).not.toBe(hmacHex("secret-b", "valeur"));
    expect(hmacHex("secret-a", "valeur")).toBe(
      createHmac("sha256", "secret-a").update("valeur").digest("hex"),
    );
  });
});

describe("generateOtp", () => {
  it("10 000 codes : tous exactement 6 chiffres", () => {
    for (let i = 0; i < 10_000; i += 1) {
      expect(generateOtp()).toMatch(/^\d{6}$/);
    }
  });

  it("complète à gauche par des zéros (des codes commençant par 0 apparaissent)", () => {
    const codes = Array.from({ length: 10_000 }, () => generateOtp());
    expect(codes.some((code) => code.startsWith("0"))).toBe(true);
  });
});

describe("safeEqualHex", () => {
  const a = sha256Hex("a");
  const b = sha256Hex("b");

  it("vrai pour deux valeurs identiques", () => {
    expect(safeEqualHex(a, sha256Hex("a"))).toBe(true);
  });

  it("faux pour deux valeurs de même longueur différentes", () => {
    expect(safeEqualHex(a, b)).toBe(false);
  });

  it("faux pour des longueurs différentes, sans lever d'erreur", () => {
    expect(safeEqualHex(a, a.slice(0, -1))).toBe(false);
    expect(safeEqualHex("", a)).toBe(false);
  });
});
