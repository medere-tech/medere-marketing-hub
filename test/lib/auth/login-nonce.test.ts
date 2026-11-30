import { describe, expect, it } from "vitest";

import {
  createLoginNonce,
  LOGIN_NONCE_COOKIE,
  LOGIN_NONCE_TTL_S,
  nonceMatches,
} from "@/lib/auth/login-nonce";

describe("createLoginNonce", () => {
  it("nonce de 32 octets en base64url (43 caractères), différent à chaque appel", () => {
    const first = createLoginNonce();
    const second = createLoginNonce();

    expect(first.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(first.nonce).not.toBe(second.nonce);
  });

  it("cookie __Host-, HttpOnly, Secure, SameSite=Strict, Path=/, 10 min, sans domain", () => {
    const { cookie } = createLoginNonce();

    expect(LOGIN_NONCE_COOKIE).toBe("__Host-mh_gnonce");
    expect(LOGIN_NONCE_TTL_S).toBe(600);
    expect(cookie).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: "strict",
      path: "/",
      maxAge: 600,
    });
    expect(cookie).not.toHaveProperty("domain");
  });
});

describe("nonceMatches", () => {
  const nonce = "A".repeat(43);

  it.each<[string, string | undefined, string | undefined, boolean]>([
    ["égaux", nonce, nonce, true],
    ["différents", nonce, "B".repeat(43), false],
    ["longueurs différentes", nonce, nonce.slice(1), false],
    ["attendu absent", undefined, nonce, false],
    ["reçu absent", nonce, undefined, false],
    ["les deux absents", undefined, undefined, false],
    ["les deux vides", "", "", false],
  ])("%s → %s", (_label, expected, actual, result) => {
    expect(nonceMatches(expected, actual)).toBe(result);
  });
});
