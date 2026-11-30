import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AccessGranted, IdentityResult } from "@/lib/auth/access";
import type { Session } from "@/lib/auth/session";

// Simulation de la portée « une requête » de React.cache : dans Next, le cache vit dans le
// dispatcher de la requête de rendu (react.react-server : ReactSharedInternals.A.getCacheForType)
// et n'est jamais partagé entre requêtes (next/dist/docs/01-app/01-getting-started/
// 06-fetching-data.md:604). Hors rendu RSC (vitest), React ne mémorise rien : on simule donc.
const requestScope = vi.hoisted(() => ({ entries: new Map<unknown, Map<unknown, unknown>>() }));
vi.mock("react", async (importOriginal) => ({
  ...(await importOriginal<typeof import("react")>()),
  cache:
    <A, R>(fn: (arg: A) => R) =>
    (arg: A): R => {
      let byArg = requestScope.entries.get(fn);
      if (byArg === undefined) {
        byArg = new Map();
        requestScope.entries.set(fn, byArg);
      }
      if (!byArg.has(arg)) byArg.set(arg, fn(arg));
      return byArg.get(arg) as R;
    },
}));

const mocks = vi.hoisted(() => ({
  cookieValue: undefined as string | undefined,
  resolveIdentity: vi.fn(),
}));
vi.mock("next/headers", () => ({
  cookies: async () => ({
    get: (name: string) =>
      name === "__Host-mh_session" && mocks.cookieValue !== undefined
        ? { name, value: mocks.cookieValue }
        : undefined,
  }),
}));
vi.mock("next/navigation", () => ({
  redirect: (url: string) => {
    throw new Error(`REDIRECT:${url}`);
  },
  notFound: () => {
    throw new Error("NOT_FOUND");
  },
}));
vi.mock("@/lib/auth/access", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/access")>()),
  resolveIdentity: mocks.resolveIdentity,
}));

const { getOptionalSession, requireApiSession, requireSession } =
  await import("@/lib/auth/require");

const TOKEN = "A".repeat(43);
const SESSION = { tokenHash: "h", subjectType: "member", subjectKey: "k" } as unknown as Session;

function granted(role: AccessGranted["role"]): IdentityResult {
  return { ok: true, session: SESSION, role, email: "membre.test@medere.fr" };
}

function newRequest() {
  requestScope.entries.clear();
}

beforeEach(() => {
  newRequest();
  mocks.cookieValue = TOKEN;
  mocks.resolveIdentity.mockResolvedValue(granted("viewer"));
});

afterEach(() => {
  vi.clearAllMocks();
});

describe("requireSession (pages et layouts)", () => {
  it("accès → { session, role, email } ; jeton du cookie __Host-mh_session transmis", async () => {
    expect(await requireSession()).toEqual({
      session: SESSION,
      role: "viewer",
      email: "membre.test@medere.fr",
    });
    expect(mocks.resolveIdentity).toHaveBeenCalledWith(TOKEN, expect.any(Date));
  });

  it.each(["no_session", "inactive", "error"] as const)(
    "%s → redirect(/connexion), jamais d'erreur 500",
    async (reason) => {
      mocks.resolveIdentity.mockResolvedValue({ ok: false, reason });

      await expect(requireSession()).rejects.toThrow("REDIRECT:/connexion");
    },
  );

  it("sans cookie → redirect(/connexion)", async () => {
    mocks.cookieValue = undefined;
    mocks.resolveIdentity.mockResolvedValue({ ok: false, reason: "no_session" });

    await expect(requireSession()).rejects.toThrow("REDIRECT:/connexion");
    expect(mocks.resolveIdentity).toHaveBeenCalledWith(undefined, expect.any(Date));
  });

  it("rôle insuffisant (invité sur manageAccess) → notFound()", async () => {
    mocks.resolveIdentity.mockResolvedValue(granted("guest"));

    await expect(requireSession("manageAccess")).rejects.toThrow("NOT_FOUND");
  });
});

describe("mémorisation pour UNE requête (React.cache)", () => {
  it("layout + page dans la même requête → une seule résolution (une seule lecture Firestore)", async () => {
    await requireSession(); // layout
    await requireSession("read"); // page
    await getOptionalSession();

    expect(mocks.resolveIdentity).toHaveBeenCalledTimes(1);
  });

  it("requête suivante → nouvelle résolution (rien ne survit à la requête)", async () => {
    await requireSession();
    newRequest();
    await requireSession();

    expect(mocks.resolveIdentity).toHaveBeenCalledTimes(2);
  });

  it("autre jeton (autre utilisateur) → jamais le résultat mémorisé d'un autre", async () => {
    await requireSession();
    mocks.cookieValue = "B".repeat(43);
    mocks.resolveIdentity.mockResolvedValue({ ok: false, reason: "no_session" });

    await expect(requireSession()).rejects.toThrow("REDIRECT:/connexion");
    expect(mocks.resolveIdentity).toHaveBeenCalledTimes(2);
    expect(mocks.resolveIdentity.mock.calls.map(([token]) => token)).toEqual([
      TOKEN,
      "B".repeat(43),
    ]);
  });
});

describe("getOptionalSession (/connexion)", () => {
  it("session valide → identité", async () => {
    expect(await getOptionalSession()).toMatchObject({ role: "viewer" });
  });

  it("aucune session → null, sans redirection", async () => {
    mocks.resolveIdentity.mockResolvedValue({ ok: false, reason: "no_session" });

    expect(await getOptionalSession()).toBeNull();
  });
});

describe("requireApiSession (Route Handlers)", () => {
  it("accès → identité", async () => {
    expect(await requireApiSession("read")).toMatchObject({ role: "viewer" });
  });

  it.each(["no_session", "inactive", "error"] as const)(
    "%s → 401 générique no-store",
    async (reason) => {
      mocks.resolveIdentity.mockResolvedValue({ ok: false, reason });

      const response = (await requireApiSession("read")) as Response;

      expect(response.status).toBe(401);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(await response.json()).toEqual({ message: "Authentification requise." });
    },
  );

  it("invité sur une action d'écriture → 403 générique", async () => {
    mocks.resolveIdentity.mockResolvedValue(granted("guest"));

    const response = (await requireApiSession("manageAccess")) as Response;

    expect(response.status).toBe(403);
    expect(await response.json()).toEqual({ message: "Accès refusé." });
  });

  it("chaque appel d'un Route Handler est résolu (pas de rendu RSC : pas de cache)", async () => {
    await requireApiSession("read");
    await requireApiSession("read");

    expect(mocks.resolveIdentity).toHaveBeenCalledTimes(2);
  });
});
