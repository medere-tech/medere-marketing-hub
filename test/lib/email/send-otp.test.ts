import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildOtpEmail,
  OtpEmailError,
  RESEND_ENDPOINT,
  RESEND_TIMEOUT_MS,
  sendOtpEmail,
} from "@/lib/email/send-otp";

// Valeurs fictives : clé de test, adresse d'invité fictive, expéditeur d'exemple.
const API_KEY = "re_cleDeTestFictive123";
const FROM = "Expéditeur de test <codes@example.invalid>";
const TO = "invite.test@novetude.com";
const CODE = "042913";

function okFetch() {
  return vi.fn<typeof fetch>(async () => Response.json({ id: "id-de-test" }, { status: 200 }));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("buildOtpEmail", () => {
  it("objet fixe sans le code ; texte de la spec ; aucun lien", () => {
    const email = buildOtpEmail(CODE);

    expect(email.subject).toBe("Votre code de connexion — Médéré Marketing Hub");
    expect(email.subject).not.toContain(CODE);
    expect(email.text).toBe(
      "Votre code : 042913. Il est valable 10 minutes et ne peut servir qu'une fois. " +
        "Si vous n'êtes pas à l'origine de cette demande, ignorez cet e-mail.\n\n" +
        "Médéré Marketing Hub",
    );
    expect(email.text).not.toMatch(/https?:|www\.|<a\b|\.fr\b|\.com\b/i);
  });
});

describe("sendOtpEmail", () => {
  it("POST JSON vers l'API Resend : Bearer, from, to (normalisé), subject, text, sans html", async () => {
    const fetchMock = okFetch();
    const timeout = vi.spyOn(AbortSignal, "timeout");

    await sendOtpEmail("  Invite.Test@NOVETUDE.com ", CODE, {
      apiKey: API_KEY,
      from: FROM,
      fetch: fetchMock,
    });

    expect(RESEND_ENDPOINT).toBe("https://api.resend.com/emails");
    expect(RESEND_TIMEOUT_MS).toBe(10_000);
    expect(timeout).toHaveBeenCalledWith(10_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0] ?? [];
    expect(url).toBe("https://api.resend.com/emails");
    expect(init?.method).toBe("POST");
    expect(init?.headers).toEqual({
      Authorization: `Bearer ${API_KEY}`,
      "Content-Type": "application/json",
    });
    expect(init?.signal).toBeInstanceOf(AbortSignal);
    const body: unknown = JSON.parse(String(init?.body));
    expect(body).toEqual({
      from: FROM,
      to: [TO],
      subject: buildOtpEmail(CODE).subject,
      text: buildOtpEmail(CODE).text,
    });
    expect(body).not.toHaveProperty("html");
  });

  it("statut non 2xx → OtpEmailError avec le seul statut, sans corps ni adresse ni clé ; un seul appel", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () =>
      Response.json({ message: `refusé pour ${TO} avec ${API_KEY}` }, { status: 422 }),
    );

    const error: unknown = await sendOtpEmail(TO, CODE, {
      apiKey: API_KEY,
      from: FROM,
      fetch: fetchMock,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(OtpEmailError);
    expect((error as OtpEmailError).httpStatus).toBe(422);
    const text = `${String((error as Error).message)} ${String((error as Error).cause)}`;
    for (const secret of [TO, "invite.test", API_KEY, CODE, "@"]) {
      expect(text).not.toContain(secret);
    }
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("erreur réseau ou délai dépassé → OtpEmailError sans statut ni cause ; un seul appel", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error(`échec réseau vers ${TO} avec ${API_KEY}`);
    });

    const error: unknown = await sendOtpEmail(TO, CODE, {
      apiKey: API_KEY,
      from: FROM,
      fetch: fetchMock,
    }).catch((caught: unknown) => caught);

    expect(error).toBeInstanceOf(OtpEmailError);
    expect((error as OtpEmailError).httpStatus).toBeUndefined();
    expect((error as Error).cause).toBeUndefined();
    expect((error as Error).message).not.toContain(TO);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it.each([
    ["adresse invalide", "a@b@c", CODE],
    ["code mal formé", TO, "12345"],
  ])("%s → OtpEmailError, aucun appel", async (_label, to, code) => {
    const fetchMock = okFetch();

    await expect(
      sendOtpEmail(to, code, { apiKey: API_KEY, from: FROM, fetch: fetchMock }),
    ).rejects.toBeInstanceOf(OtpEmailError);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("fetch global par défaut", async () => {
    const fetchMock = okFetch();
    vi.spyOn(globalThis, "fetch").mockImplementation(fetchMock);

    await sendOtpEmail(TO, CODE, { apiKey: API_KEY, from: FROM });

    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});
