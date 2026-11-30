import { describe, expect, it, vi } from "vitest";

import {
  GUEST_MESSAGES,
  isPlausibleCode,
  requestGuestCode,
  verifyGuestCode,
} from "@/lib/auth/guest-sign-in-flow";

const EMAIL = "invite.test@novetude.com";

function reply(status: number, body: unknown = {}) {
  return Response.json(body, { status });
}

function fakeFetch(answer: Response | Error) {
  return vi.fn<typeof fetch>(async () => {
    if (answer instanceof Error) throw answer;
    return answer;
  });
}

const JSON_POST = {
  method: "POST",
  headers: { "Content-Type": "application/json" },
  credentials: "same-origin",
  cache: "no-store",
};

describe("messages", () => {
  it("génériques, en français, sans détail de raison", () => {
    expect(GUEST_MESSAGES).toEqual({
      sending: "Envoi en cours…",
      codeSent: "Si cette adresse est autorisée, un code vient d'être envoyé.",
      verifying: "Vérification en cours…",
      invalid: "Code invalide ou expiré.",
      rateLimited: "Trop de tentatives. Réessayez plus tard.",
      error: "Une erreur est survenue. Demandez un nouveau code.",
    });
  });
});

describe("requestGuestCode", () => {
  it("POST JSON same-origin no-store vers /api/auth/otp/request ; 200 → code_sent (message unique)", async () => {
    const fetchMock = fakeFetch(reply(200));

    expect(await requestGuestCode(EMAIL, { fetch: fetchMock })).toEqual({
      status: "code_sent",
      message: GUEST_MESSAGES.codeSent,
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/otp/request", {
      ...JSON_POST,
      body: JSON.stringify({ email: EMAIL }),
    });
  });

  it.each<[string, Response | Error, string, string]>([
    ["429", reply(429), "rate_limited", GUEST_MESSAGES.rateLimited],
    ["400", reply(400), "error", GUEST_MESSAGES.error],
    ["500", reply(500), "error", GUEST_MESSAGES.error],
    ["erreur réseau", new Error("réseau"), "error", GUEST_MESSAGES.error],
  ])("%s → %s", async (_label, answer, status, message) => {
    expect(await requestGuestCode(EMAIL, { fetch: fakeFetch(answer) })).toEqual({
      status,
      message,
    });
  });
});

describe("isPlausibleCode", () => {
  it.each<[string, boolean]>([
    ["123456", true],
    ["000000", true],
    ["12345", false],
    ["1234567", false],
    ["12a456", false],
    [" 123456", false],
    ["", false],
  ])("%j → %s", (code, expected) => {
    expect(isPlausibleCode(code)).toBe(expected);
  });
});

describe("verifyGuestCode", () => {
  it("POST JSON vers /api/auth/otp/verify ; 200 → success et navigation vers /", async () => {
    const fetchMock = fakeFetch(reply(200));
    const navigate = vi.fn();

    expect(await verifyGuestCode(EMAIL, "123456", { fetch: fetchMock, navigate })).toEqual({
      status: "success",
    });
    expect(fetchMock).toHaveBeenCalledWith("/api/auth/otp/verify", {
      ...JSON_POST,
      body: JSON.stringify({ email: EMAIL, code: "123456" }),
    });
    expect(navigate).toHaveBeenCalledWith("/");
  });

  it("code mal formé → invalid, sans appel réseau (n'épuise pas les essais)", async () => {
    const fetchMock = fakeFetch(reply(200));
    const navigate = vi.fn();

    expect(await verifyGuestCode(EMAIL, "12a45", { fetch: fetchMock, navigate })).toEqual({
      status: "invalid",
      message: GUEST_MESSAGES.invalid,
    });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it.each<[string, Response | Error, string, string]>([
    ["401", reply(401), "invalid", GUEST_MESSAGES.invalid],
    ["400", reply(400), "invalid", GUEST_MESSAGES.invalid],
    ["429", reply(429), "rate_limited", GUEST_MESSAGES.rateLimited],
    ["500", reply(500), "error", GUEST_MESSAGES.error],
    ["403", reply(403), "error", GUEST_MESSAGES.error],
    ["erreur réseau", new Error("réseau"), "error", GUEST_MESSAGES.error],
  ])("%s → %s, pas de navigation", async (_label, answer, status, message) => {
    const navigate = vi.fn();

    expect(await verifyGuestCode(EMAIL, "123456", { fetch: fakeFetch(answer), navigate })).toEqual({
      status,
      message,
    });
    expect(navigate).not.toHaveBeenCalled();
  });
});
