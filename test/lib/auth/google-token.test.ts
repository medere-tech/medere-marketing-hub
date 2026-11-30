import { createSign, generateKeyPairSync, type KeyObject } from "node:crypto";

import { OAuth2Client } from "google-auth-library";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  CERTS_DEADLINE_MS,
  createGoogleIdTokenVerifier,
  createSharedGoogleClient,
  GOOGLE_ISSUERS,
  GoogleTokenError,
  GoogleTokenUnavailableError,
} from "@/lib/auth/google-token";

// Vrais jetons RS256 signés par une clé RSA générée ici ; aucun appel réseau : seule la méthode
// publique getFederatedSignonCertsAsync() (oauth2client.d.ts:575) est remplacée pour fournir
// la clé publique de test. Toute la vérification (signature, exp, iat, aud, iss) est réelle.
const CLIENT_ID = "1234567890-abc123def456.apps.googleusercontent.com";
const KID = "kid-de-test";
const EMAIL = "membre.test@medere.fr";

const keys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const otherKeys = generateKeyPairSync("rsa", { modulusLength: 2048 });
const PUBLIC_PEM = keys.publicKey.export({ type: "spki", format: "pem" }).toString();

const nowS = () => Math.floor(Date.now() / 1000);

function part(value: object): string {
  return Buffer.from(JSON.stringify(value)).toString("base64url");
}

function basePayload(): Record<string, unknown> {
  return {
    iss: "https://accounts.google.com",
    aud: CLIENT_ID,
    sub: "1000000000000000000001",
    email: EMAIL,
    email_verified: true,
    hd: "medere.fr",
    nonce: "nonce-de-test",
    iat: nowS() - 10,
    exp: nowS() + 3600,
  };
}

function signToken(
  payload: Record<string, unknown>,
  options: { key?: KeyObject; header?: Record<string, unknown> } = {},
): string {
  const header = options.header ?? { alg: "RS256", kid: KID, typ: "JWT" };
  const signed = `${part(header)}.${part(payload)}`;
  const signature = createSign("RSA-SHA256")
    .update(signed)
    .sign(options.key ?? keys.privateKey)
    .toString("base64url");
  return `${signed}.${signature}`;
}

function clientWithTestCerts(): OAuth2Client {
  const client = new OAuth2Client();
  vi.spyOn(client, "getFederatedSignonCertsAsync").mockResolvedValue({
    certs: { [KID]: PUBLIC_PEM },
    format: "PEM",
  } as Awaited<ReturnType<OAuth2Client["getFederatedSignonCertsAsync"]>>);
  return client;
}

async function refusal(token: string, client = clientWithTestCerts()): Promise<unknown> {
  return createGoogleIdTokenVerifier(CLIENT_ID, client)(token).catch((caught: unknown) => caught);
}

async function expectRefused(token: string, client?: OAuth2Client) {
  const error = await refusal(token, client);
  expect(error).toBeInstanceOf(GoogleTokenError);
  const text = `${String((error as Error).message)} ${String((error as Error).cause)}`;
  expect(text).not.toContain("@");
  expect(text).not.toContain(EMAIL);
  expect(text).not.toContain(token.slice(0, 20));
  expect((error as Error).cause).toBeUndefined();
}

let fetchSpy: ReturnType<typeof vi.spyOn>;

beforeEach(() => {
  // Filet : aucun test ne doit toucher le réseau.
  fetchSpy = vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("réseau interdit en test"));
});

afterEach(() => {
  expect(fetchSpy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});

describe("createGoogleIdTokenVerifier : jetons acceptés", () => {
  it("jeton valide → identité (email, email_verified, hd, nonce, iat)", async () => {
    const payload = basePayload();
    const identity = await createGoogleIdTokenVerifier(
      CLIENT_ID,
      clientWithTestCerts(),
    )(signToken(payload));

    expect(identity).toEqual({
      email: EMAIL,
      emailVerified: true,
      hostedDomain: "medere.fr",
      nonce: "nonce-de-test",
      issuedAt: payload.iat,
    });
  });

  it("émetteur « accounts.google.com » (sans https) accepté", async () => {
    const identity = await createGoogleIdTokenVerifier(
      CLIENT_ID,
      clientWithTestCerts(),
    )(signToken({ ...basePayload(), iss: "accounts.google.com" }));

    expect(identity.email).toBe(EMAIL);
  });

  it("claims absents restitués comme absents (hd, nonce, email_verified)", async () => {
    const rest = basePayload();
    delete rest.hd;
    delete rest.nonce;
    delete rest.email_verified;

    const identity = await createGoogleIdTokenVerifier(
      CLIENT_ID,
      clientWithTestCerts(),
    )(signToken(rest));

    expect(identity.hostedDomain).toBeUndefined();
    expect(identity.nonce).toBeUndefined();
    expect(identity.emailVerified).toBeUndefined();
  });

  it("client par défaut : OAuth2Client créé par la fabrique (certificats de test sur le prototype)", async () => {
    vi.spyOn(OAuth2Client.prototype, "getFederatedSignonCertsAsync").mockResolvedValue({
      certs: { [KID]: PUBLIC_PEM },
      format: "PEM",
    } as Awaited<ReturnType<OAuth2Client["getFederatedSignonCertsAsync"]>>);

    const identity = await createGoogleIdTokenVerifier(CLIENT_ID)(signToken(basePayload()));

    expect(identity.email).toBe(EMAIL);
  });
});

describe("createGoogleIdTokenVerifier : jetons refusés (GoogleTokenError sans PII)", () => {
  it("expiré (au-delà de la tolérance de 300 s)", async () => {
    await expectRefused(signToken({ ...basePayload(), iat: nowS() - 7200, exp: nowS() - 3600 }));
  });

  it("émis dans le futur (au-delà de la tolérance)", async () => {
    await expectRefused(signToken({ ...basePayload(), iat: nowS() + 3600, exp: nowS() + 7200 }));
  });

  it("durée de vie supérieure à 24 h", async () => {
    await expectRefused(signToken({ ...basePayload(), exp: nowS() + 2 * 86400 }));
  });

  it("mauvaise audience", async () => {
    await expectRefused(
      signToken({ ...basePayload(), aud: "999-autre.apps.googleusercontent.com" }),
    );
  });

  it("mauvais émetteur", async () => {
    await expectRefused(signToken({ ...basePayload(), iss: "https://evil.example.invalid" }));
  });

  it("signature altérée (charge utile modifiée après signature)", async () => {
    const [header, , signature] = signToken(basePayload()).split(".");
    const forged = part({ ...basePayload(), email: "autre.membre@medere.fr" });

    await expectRefused(`${header}.${forged}.${signature}`);
  });

  it('alg "none" sans signature', async () => {
    const token = `${part({ alg: "none", kid: KID, typ: "JWT" })}.${part(basePayload())}.`;

    await expectRefused(token);
  });

  it("signé par une autre clé avec le même kid", async () => {
    await expectRefused(signToken(basePayload(), { key: otherKeys.privateKey }));
  });

  it("kid inconnu", async () => {
    await expectRefused(
      signToken(basePayload(), { header: { alg: "RS256", kid: "kid-inconnu", typ: "JWT" } }),
    );
  });

  it("jeton mal formé", async () => {
    await expectRefused("pas.un-jeton");
  });

  it("émetteur « googleapis.com » (accepté par défaut par la bibliothèque) → refusé", async () => {
    await expectRefused(signToken({ ...basePayload(), iss: "googleapis.com" }));
  });

  it("émetteur « googleapis.com » refusé même avec un OAuth2Client aux émetteurs par défaut", async () => {
    const client = new OAuth2Client();
    expect(client.issuers).toContain("googleapis.com");
    vi.spyOn(client, "getFederatedSignonCertsAsync").mockResolvedValue({
      certs: { [KID]: PUBLIC_PEM },
      format: "PEM",
    } as Awaited<ReturnType<OAuth2Client["getFederatedSignonCertsAsync"]>>);

    await expectRefused(signToken({ ...basePayload(), iss: "googleapis.com" }), client);
  });

  it("vérification sans charge utile → GoogleTokenError", async () => {
    const client = clientWithTestCerts();
    vi.spyOn(client, "verifySignedJwtWithCertsAsync").mockResolvedValue({
      getPayload: () => undefined,
    } as unknown as Awaited<ReturnType<OAuth2Client["verifySignedJwtWithCertsAsync"]>>);

    await expectRefused("x.y.z", client);
  });

  it("audience = ID client et émetteurs explicites transmis à la vérification", async () => {
    const client = clientWithTestCerts();
    const verify = vi.spyOn(client, "verifySignedJwtWithCertsAsync");
    const token = signToken(basePayload());

    await createGoogleIdTokenVerifier(CLIENT_ID, client)(token);

    expect(verify).toHaveBeenCalledWith(token, { [KID]: PUBLIC_PEM }, CLIENT_ID, [
      "accounts.google.com",
      "https://accounts.google.com",
    ]);
  });
});

describe("createGoogleIdTokenVerifier : certificats indisponibles (GoogleTokenUnavailableError)", () => {
  async function unavailable(client: OAuth2Client) {
    const error: unknown = await createGoogleIdTokenVerifier(
      CLIENT_ID,
      client,
    )(signToken(basePayload())).catch((caught: unknown) => caught);
    expect(error).toBeInstanceOf(GoogleTokenUnavailableError);
    expect(error).not.toBeInstanceOf(GoogleTokenError);
    expect((error as Error).message).toBe("Certificats Google indisponibles.");
    expect((error as Error).cause).toBeUndefined();
  }

  it("échec de récupération des certificats → erreur distincte, message fixe", async () => {
    const client = new OAuth2Client();
    vi.spyOn(client, "getFederatedSignonCertsAsync").mockRejectedValue(
      new Error(`panne avec ${EMAIL}`),
    );

    await unavailable(client);
  });

  it("récupération qui ne répond pas → erreur distincte après le délai global de 8 s", async () => {
    vi.useFakeTimers();
    try {
      const client = new OAuth2Client();
      vi.spyOn(client, "getFederatedSignonCertsAsync").mockReturnValue(new Promise(() => {}));
      const pending = createGoogleIdTokenVerifier(
        CLIENT_ID,
        client,
      )(signToken(basePayload())).catch((caught: unknown) => caught);

      await vi.advanceTimersByTimeAsync(CERTS_DEADLINE_MS);

      expect(await pending).toBeInstanceOf(GoogleTokenUnavailableError);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("client OAuth2 partagé", () => {
  it("délai de 5 s par requête et émetteurs exactement accounts.google.com / https://accounts.google.com", () => {
    const client = createSharedGoogleClient();

    expect(GOOGLE_ISSUERS).toEqual(["accounts.google.com", "https://accounts.google.com"]);
    expect(client.issuers).toEqual(["accounts.google.com", "https://accounts.google.com"]);
    expect(client.transporter.defaults.timeout).toBe(5000);
    expect(CERTS_DEADLINE_MS).toBe(8000);
  });

  it("deux vérifications avec le même client → un seul appel de certificats (cache max-age)", async () => {
    const client = createSharedGoogleClient();
    const request = vi.spyOn(client.transporter, "request").mockResolvedValue({
      data: { [KID]: PUBLIC_PEM },
      headers: new Headers({ "cache-control": "public, max-age=3600" }),
    } as unknown as Awaited<ReturnType<typeof client.transporter.request>>);
    const verify = createGoogleIdTokenVerifier(CLIENT_ID, client);

    await verify(signToken(basePayload()));
    await verify(signToken(basePayload()));

    expect(request).toHaveBeenCalledTimes(1);
  });
});
