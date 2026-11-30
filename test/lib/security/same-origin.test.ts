import { describe, expect, it } from "vitest";

import { assertSameOrigin } from "@/lib/security/same-origin";

const APP_ORIGIN = "https://app.example.invalid";

describe("assertSameOrigin", () => {
  it("Origin exactement égal à APP_ORIGIN → null (requête acceptée)", () => {
    expect(assertSameOrigin(new Headers({ origin: APP_ORIGIN }), APP_ORIGIN)).toBeNull();
  });

  it.each<[string, Record<string, string>]>([
    ["Origin absent", {}],
    ["autre origine", { origin: "https://evil.example.invalid" }],
    ["même hôte, autre schéma", { origin: "http://app.example.invalid" }],
    ["même hôte, autre port", { origin: "https://app.example.invalid:8443" }],
    ['Origin "null"', { origin: "null" }],
    ["Origin vide", { origin: "" }],
    ["barre finale", { origin: `${APP_ORIGIN}/` }],
    ["casse différente", { origin: "https://APP.example.invalid" }],
    ["Referer seul (ignoré)", { referer: `${APP_ORIGIN}/connexion` }],
  ])("%s → 403 générique", async (_label, init) => {
    const response = assertSameOrigin(new Headers(init), APP_ORIGIN);

    expect(response?.status).toBe(403);
    expect(await response?.json()).toEqual({ message: "Accès refusé." });
    expect(response?.headers.get("cache-control")).toBe("no-store");
  });
});
