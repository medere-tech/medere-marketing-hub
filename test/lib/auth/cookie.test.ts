import { describe, expect, it } from "vitest";

import { SESSION_COOKIE, sessionCookieAttributes } from "@/lib/auth/cookie";

const NOW = new Date("2026-01-05T08:00:00.000Z");
const DAY_MS = 24 * 60 * 60 * 1000;

describe("SESSION_COOKIE", () => {
  it("porte le préfixe __Host-", () => {
    expect(SESSION_COOKIE).toBe("__Host-mh_session");
  });
});

describe("sessionCookieAttributes", () => {
  it("HttpOnly, Secure, SameSite=Lax, Path=/ et Max-Age en secondes", () => {
    const expiresAt = new Date(NOW.getTime() + 30 * DAY_MS);

    expect(sessionCookieAttributes(expiresAt, NOW)).toEqual({
      httpOnly: true,
      secure: true,
      sameSite: "lax",
      path: "/",
      maxAge: 30 * 24 * 60 * 60,
    });
  });

  it("exigences du préfixe __Host- : secure, path « / » et aucun domain", () => {
    const attributes = sessionCookieAttributes(new Date(NOW.getTime() + DAY_MS), NOW);

    expect(attributes.secure).toBe(true);
    expect(attributes.path).toBe("/");
    expect(attributes).not.toHaveProperty("domain");
  });

  it("arrondit à la seconde inférieure : le cookie n'expire jamais après la session", () => {
    const expiresAt = new Date(NOW.getTime() + 1_999);

    expect(sessionCookieAttributes(expiresAt, NOW).maxAge).toBe(1);
  });

  it("session déjà expirée → Max-Age 0, jamais négatif", () => {
    const expiresAt = new Date(NOW.getTime() - 5_000);

    expect(sessionCookieAttributes(expiresAt, NOW).maxAge).toBe(0);
  });
});
