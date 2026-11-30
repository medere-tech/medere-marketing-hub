import { describe, expect, it, vi } from "vitest";

import {
  buildGisConfig,
  completeSignIn,
  fetchLoginNonce,
  GIS_BUTTON_OPTIONS,
  GIS_SCRIPT_URL,
  type GisCredentialResponse,
  type GisIdConfiguration,
  readGis,
  SIGN_IN_MESSAGES,
  startGoogleSignIn,
  submitGoogleCredential,
} from "@/lib/auth/google-sign-in-flow";

const CLIENT_ID = "1234567890-abc123def456.apps.googleusercontent.com";
const NONCE = "N".repeat(43);

function jsonReply(status: number, body: unknown = {}) {
  return Response.json(body, { status });
}

function fakeFetch(...replies: Array<Response | Error>) {
  const queue = [...replies];
  return vi.fn<typeof fetch>(async () => {
    const next = queue.shift();
    if (next === undefined) throw new Error("aucune réponse prévue");
    if (next instanceof Error) throw next;
    return next;
  });
}

function fakeGis() {
  const configs: GisIdConfiguration[] = [];
  return {
    configs,
    gis: {
      initialize: vi.fn((config: GisIdConfiguration) => {
        configs.push(config);
      }),
      renderButton: vi.fn(),
    },
  };
}

describe("constantes", () => {
  it("script officiel GIS, bouton en français", () => {
    expect(GIS_SCRIPT_URL).toBe("https://accounts.google.com/gsi/client");
    expect(GIS_BUTTON_OPTIONS).toEqual({
      type: "standard",
      theme: "outline",
      size: "large",
      text: "signin_with",
      shape: "rectangular",
      locale: "fr",
    });
  });
});

describe("buildGisConfig", () => {
  it("popup, FedCM pour le bouton, aucune connexion automatique, nonce transmis", () => {
    const callback = vi.fn();

    expect(buildGisConfig(CLIENT_ID, NONCE, callback)).toEqual({
      client_id: CLIENT_ID,
      nonce: NONCE,
      callback,
      ux_mode: "popup",
      context: "signin",
      auto_select: false,
      use_fedcm_for_button: true,
      button_auto_select: false,
    });
  });
});

describe("readGis", () => {
  it.each<[string, unknown, boolean]>([
    ["absent", {}, false],
    ["window nul", null, false],
    ["accounts absent", { google: {} }, false],
    ["id incomplet", { google: { accounts: { id: { initialize: () => undefined } } } }, false],
    [
      "présent",
      {
        google: {
          accounts: { id: { initialize: () => undefined, renderButton: () => undefined } },
        },
      },
      true,
    ],
  ])("%s → %s", (_label, win, present) => {
    expect(readGis(win) !== undefined).toBe(present);
  });
});

describe("fetchLoginNonce", () => {
  it("GET same-origin no-store → nonce", async () => {
    const fetchMock = fakeFetch(jsonReply(200, { nonce: NONCE }));

    expect(await fetchLoginNonce({ fetch: fetchMock })).toBe(NONCE);
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/google/nonce", {
      method: "GET",
      credentials: "same-origin",
      cache: "no-store",
    });
  });

  it.each<[string, Response | Error]>([
    ["statut d'erreur", jsonReply(500)],
    ["corps sans nonce", jsonReply(200, { autre: 1 })],
    ["nonce non chaîne", jsonReply(200, { nonce: 42 })],
    ["nonce vide", jsonReply(200, { nonce: "" })],
    ["corps non JSON", new Response("pas du json", { status: 200 })],
    ["erreur réseau", new Error("réseau")],
  ])("%s → null", async (_label, reply) => {
    expect(await fetchLoginNonce({ fetch: fakeFetch(reply) })).toBeNull();
  });
});

describe("submitGoogleCredential", () => {
  it("POST JSON same-origin no-store ; 200 → success", async () => {
    const fetchMock = fakeFetch(jsonReply(200));

    expect(await submitGoogleCredential("jeton", { fetch: fetchMock })).toEqual({
      status: "success",
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/google", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ credential: "jeton" }),
      credentials: "same-origin",
      cache: "no-store",
    });
  });

  it.each<[string, Response | Error, string, string]>([
    ["403", jsonReply(403), "refused", SIGN_IN_MESSAGES.refused],
    ["429", jsonReply(429), "rate_limited", SIGN_IN_MESSAGES.rateLimited],
    ["500", jsonReply(500), "error", SIGN_IN_MESSAGES.error],
    ["400", jsonReply(400), "error", SIGN_IN_MESSAGES.error],
    ["erreur réseau", new Error("réseau"), "error", SIGN_IN_MESSAGES.error],
  ])("%s → %s, message générique", async (_label, reply, status, message) => {
    expect(await submitGoogleCredential("jeton", { fetch: fakeFetch(reply) })).toEqual({
      status,
      message,
    });
  });
});

describe("completeSignIn", () => {
  it("succès → navigation vers /", async () => {
    const navigate = vi.fn();

    const result = await completeSignIn(
      { credential: "jeton" },
      { fetch: fakeFetch(jsonReply(200)), navigate },
    );

    expect(result).toEqual({ status: "success" });
    expect(navigate).toHaveBeenCalledWith("/");
  });

  it("réponse GIS sans credential → erreur, aucun appel réseau", async () => {
    const fetchMock = fakeFetch();
    const navigate = vi.fn();

    expect(
      await completeSignIn({} as GisCredentialResponse, { fetch: fetchMock, navigate }),
    ).toEqual({ status: "error", message: SIGN_IN_MESSAGES.error });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(navigate).not.toHaveBeenCalled();
  });

  it("refus → pas de navigation", async () => {
    const navigate = vi.fn();

    expect(
      (await completeSignIn({ credential: "j" }, { fetch: fakeFetch(jsonReply(403)), navigate }))
        .status,
    ).toBe("refused");
    expect(navigate).not.toHaveBeenCalled();
  });
});

describe("startGoogleSignIn", () => {
  function setup(...replies: Array<Response | Error>) {
    const { gis, configs } = fakeGis();
    const events: string[] = [];
    const navigate = vi.fn();
    const element = { kind: "conteneur" } as unknown as HTMLElement;
    const params = {
      clientId: CLIENT_ID,
      element,
      gis,
      deps: { fetch: fakeFetch(...replies), navigate },
      onStatus: (message: string) => events.push(`status:${message}`),
      onError: (message: string) => events.push(`error:${message}`),
    };
    return { gis, configs, events, navigate, element, params };
  }

  it("GIS absent → message d'indisponibilité, aucun appel", async () => {
    const { params, events } = setup();

    await startGoogleSignIn({ ...params, gis: undefined });

    expect(events).toEqual([`error:${SIGN_IN_MESSAGES.unavailable}`]);
  });

  it("nonce indisponible → message, bouton non rendu", async () => {
    const { params, events, gis } = setup(jsonReply(500));

    await startGoogleSignIn(params);

    expect(events).toEqual([`error:${SIGN_IN_MESSAGES.unavailable}`]);
    expect(gis.renderButton).not.toHaveBeenCalled();
  });

  it("initialise GIS avec le nonce puis rend le bouton dans le conteneur", async () => {
    const { params, gis, configs, element } = setup(jsonReply(200, { nonce: NONCE }));

    await startGoogleSignIn(params);

    expect(configs[0]?.nonce).toBe(NONCE);
    expect(configs[0]?.client_id).toBe(CLIENT_ID);
    expect(gis.renderButton).toHaveBeenCalledWith(element, GIS_BUTTON_OPTIONS);
  });

  it("credential reçu, succès → statut « connexion en cours », navigation", async () => {
    const { params, configs, events, navigate } = setup(
      jsonReply(200, { nonce: NONCE }),
      jsonReply(200),
    );
    await startGoogleSignIn(params);

    await configs[0]?.callback({ credential: "jeton" });

    expect(events).toEqual([`status:${SIGN_IN_MESSAGES.pending}`]);
    expect(navigate).toHaveBeenCalledWith("/");
  });

  it("refus → message, puis nouveau nonce et bouton réinitialisé (nonce à usage unique)", async () => {
    const second = "M".repeat(43);
    const { params, configs, events, gis } = setup(
      jsonReply(200, { nonce: NONCE }),
      jsonReply(403),
      jsonReply(200, { nonce: second }),
    );
    await startGoogleSignIn(params);

    await configs[0]?.callback({ credential: "jeton" });

    expect(events).toEqual([
      `status:${SIGN_IN_MESSAGES.pending}`,
      "status:",
      `error:${SIGN_IN_MESSAGES.refused}`,
    ]);
    expect(configs[1]?.nonce).toBe(second);
    expect(gis.renderButton).toHaveBeenCalledTimes(2);
  });
});
