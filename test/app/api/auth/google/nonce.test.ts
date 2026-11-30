import { afterEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({ cookieSet: vi.fn() }));
vi.mock("next/headers", () => ({ cookies: async () => ({ set: mocks.cookieSet }) }));

const { GET } = await import("@/app/api/auth/google/nonce/route");

function get(headers: Record<string, string> = {}): Request {
  return new Request("https://app.example.invalid/api/auth/google/nonce", { headers });
}

afterEach(() => {
  vi.clearAllMocks();
});

describe("GET /api/auth/google/nonce", () => {
  it.each<[string, Record<string, string>]>([
    ["Sec-Fetch-Site absent (navigateur ancien, outil)", {}],
    ["Sec-Fetch-Site: same-origin", { "sec-fetch-site": "same-origin" }],
  ])(
    "%s → cookie __Host-mh_gnonce (10 min, Strict) et même nonce, no-store",
    async (_label, headers) => {
      const response = await GET(get(headers));

      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("no-store");
      const body = (await response.json()) as { nonce: string };
      expect(body.nonce).toMatch(/^[A-Za-z0-9_-]{43}$/);
      expect(mocks.cookieSet).toHaveBeenCalledWith("__Host-mh_gnonce", body.nonce, {
        httpOnly: true,
        secure: true,
        sameSite: "strict",
        path: "/",
        maxAge: 600,
      });
    },
  );

  it.each(["cross-site", "same-site", "none"])(
    "Sec-Fetch-Site: %s → 403 générique, aucun cookie posé",
    async (site) => {
      const response = await GET(get({ "sec-fetch-site": site }));

      expect(response.status).toBe(403);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ message: "Accès refusé." });
      expect(mocks.cookieSet).not.toHaveBeenCalled();
    },
  );

  it("nouveau nonce à chaque appel", async () => {
    const first = (await (await GET(get())).json()) as { nonce: string };
    const second = (await (await GET(get())).json()) as { nonce: string };

    expect(first.nonce).not.toBe(second.nonce);
  });
});
