import { afterEach, describe, expect, it, vi } from "vitest";

import { EnvError, parseEnv } from "@/lib/security/env";

const PRIVATE_KEY_BODY = "MIIEvQIBADANBgkqhkiG9w0BAQEFAASC";
const PRIVATE_KEY = `-----BEGIN PRIVATE KEY-----\n${PRIVATE_KEY_BODY}\n-----END PRIVATE KEY-----\n`;
// Exemple de la doc officielle Google (get-google-api-clientid), aucune valeur réelle.
const GOOGLE_CLIENT_ID = "1234567890-abc123def456.apps.googleusercontent.com";
const PRIVATE_KEY_ESCAPED = PRIVATE_KEY.replaceAll("\n", "\\n");

function validRaw(): Record<string, string | undefined> {
  return {
    VERCEL_ENV: "production",
    APP_ORIGIN: "https://kpi-marketing.medere.fr",
    FIREBASE_PROJECT_ID: "medere-marketing-hub",
    FIREBASE_CLIENT_EMAIL: "admin-sdk@medere-marketing-hub.iam.gserviceaccount.com",
    FIREBASE_PRIVATE_KEY: PRIVATE_KEY,
    PII_PEPPER: "p".repeat(32),
    RESEND_API_KEY: "re_valeurDeTestSecrete123",
    RESEND_FROM: "Médéré Marketing Hub <codes@notifications.medere.fr>",
    UPSTASH_REDIS_REST_URL: "https://eu1-test.upstash.io",
    UPSTASH_REDIS_REST_TOKEN: "jetonUpstashSecret456",
    GOOGLE_CLIENT_ID: GOOGLE_CLIENT_ID,
  };
}

function errorOf(fn: () => unknown): EnvError {
  try {
    fn();
  } catch (error) {
    if (error instanceof EnvError) return error;
    throw error;
  }
  throw new Error("EnvError attendue, aucune erreur levée");
}

describe("parseEnv", () => {
  it("renvoie un objet typé quand l'environnement est complet", () => {
    const env = parseEnv(validRaw());
    expect(env).toEqual({
      APP_ORIGIN: "https://kpi-marketing.medere.fr",
      FIREBASE_PROJECT_ID: "medere-marketing-hub",
      FIREBASE_CLIENT_EMAIL: "admin-sdk@medere-marketing-hub.iam.gserviceaccount.com",
      FIREBASE_PRIVATE_KEY: PRIVATE_KEY,
      PII_PEPPER: "p".repeat(32),
      RESEND_API_KEY: "re_valeurDeTestSecrete123",
      RESEND_FROM: "Médéré Marketing Hub <codes@notifications.medere.fr>",
      UPSTASH_REDIS_REST_URL: "https://eu1-test.upstash.io",
      UPSTASH_REDIS_REST_TOKEN: "jetonUpstashSecret456",
      GOOGLE_CLIENT_ID: GOOGLE_CLIENT_ID,
    });
  });

  it("ignore les variables inconnues (elles ne sont pas dans l'objet)", () => {
    const env = parseEnv({ ...validRaw(), AUTRE: "x" });
    expect(env).not.toHaveProperty("AUTRE");
    expect(env).not.toHaveProperty("VERCEL_ENV");
  });

  it("une variable manquante → EnvError qui cite son nom et aucune valeur", () => {
    const raw = validRaw();
    delete raw.RESEND_API_KEY;
    const error = errorOf(() => parseEnv(raw));
    expect(error).toBeInstanceOf(Error);
    expect(error.name).toBe("EnvError");
    expect(error.message).toContain("RESEND_API_KEY");
    for (const value of Object.values(validRaw())) {
      if (value !== undefined && value !== "production") {
        expect(error.message).not.toContain(value);
      }
    }
    expect(error.message).not.toContain(PRIVATE_KEY_BODY);
  });

  it("une variable vide est traitée comme manquante", () => {
    const error = errorOf(() => parseEnv({ ...validRaw(), UPSTASH_REDIS_REST_TOKEN: "" }));
    expect(error.message).toContain("UPSTASH_REDIS_REST_TOKEN");
  });

  it("liste toutes les variables manquantes", () => {
    const error = errorOf(() => parseEnv({}));
    for (const name of [
      "APP_ORIGIN",
      "FIREBASE_PROJECT_ID",
      "FIREBASE_CLIENT_EMAIL",
      "FIREBASE_PRIVATE_KEY",
      "PII_PEPPER",
      "RESEND_API_KEY",
      "RESEND_FROM",
      "UPSTASH_REDIS_REST_URL",
      "UPSTASH_REDIS_REST_TOKEN",
      "GOOGLE_CLIENT_ID",
    ]) {
      expect(error.message).toContain(name);
    }
  });

  it("une variable invalide → EnvError qui cite son nom sans sa valeur", () => {
    const error = errorOf(() =>
      parseEnv({ ...validRaw(), RESEND_API_KEY: "sk_mauvaisPrefixeSecret" }),
    );
    expect(error.message).toContain("RESEND_API_KEY");
    expect(error.message).not.toContain("sk_mauvaisPrefixeSecret");
  });

  it("PII_PEPPER de 31 caractères → refus ; 32 → accepté", () => {
    const error = errorOf(() => parseEnv({ ...validRaw(), PII_PEPPER: "p".repeat(31) }));
    expect(error.message).toContain("PII_PEPPER");
    expect(parseEnv({ ...validRaw(), PII_PEPPER: "p".repeat(32) }).PII_PEPPER).toHaveLength(32);
  });

  it("clé privée avec \\n littéraux → convertie en vrais retours à la ligne", () => {
    const env = parseEnv({ ...validRaw(), FIREBASE_PRIVATE_KEY: PRIVATE_KEY_ESCAPED });
    expect(env.FIREBASE_PRIVATE_KEY).toBe(PRIVATE_KEY);
    expect(env.FIREBASE_PRIVATE_KEY).not.toContain("\\n");
  });

  it("clé privée sans en-tête PEM → refus", () => {
    const error = errorOf(() =>
      parseEnv({ ...validRaw(), FIREBASE_PRIVATE_KEY: "-----BEGIN RSA KEY-----\nabc" }),
    );
    expect(error.message).toContain("FIREBASE_PRIVATE_KEY");
  });

  it("FIREBASE_CLIENT_EMAIL qui n'est pas un e-mail → refus", () => {
    const error = errorOf(() => parseEnv({ ...validRaw(), FIREBASE_CLIENT_EMAIL: "pas-un-email" }));
    expect(error.message).toContain("FIREBASE_CLIENT_EMAIL");
  });

  it("RESEND_FROM différent de l'expéditeur attendu → refus", () => {
    const error = errorOf(() =>
      parseEnv({ ...validRaw(), RESEND_FROM: "Autre <codes@notifications.medere.fr>" }),
    );
    expect(error.message).toContain("RESEND_FROM");
  });

  it("UPSTASH_REDIS_REST_URL en http → refus", () => {
    const error = errorOf(() =>
      parseEnv({ ...validRaw(), UPSTASH_REDIS_REST_URL: "http://eu1-test.upstash.io" }),
    );
    expect(error.message).toContain("UPSTASH_REDIS_REST_URL");
  });

  it.each([
    ["sans suffixe", "1234567890-abc123def456"],
    ["suffixe imité", "1234567890-abc.apps.googleusercontent.com.evil.io"],
    ["suffixe seul", ".apps.googleusercontent.com"],
    ["espaces", " 1234567890-abc.apps.googleusercontent.com"],
  ])("GOOGLE_CLIENT_ID %s → refus", (_label, value) => {
    const error = errorOf(() => parseEnv({ ...validRaw(), GOOGLE_CLIENT_ID: value }));
    expect(error.message).toContain("GOOGLE_CLIENT_ID");
  });

  it("APP_ORIGIN qui n'est pas une URL → refus", () => {
    const error = errorOf(() => parseEnv({ ...validRaw(), APP_ORIGIN: "kpi-marketing" }));
    expect(error.message).toContain("APP_ORIGIN");
  });

  describe("APP_ORIGIN : origine nue", () => {
    for (const value of [
      "https://kpi-marketing.medere.fr/",
      "https://kpi-marketing.medere.fr/connexion",
      "https://kpi-marketing.medere.fr?x=1",
      "https://kpi-marketing.medere.fr#ancre",
      "https://KPI-marketing.medere.fr",
      "https://kpi-marketing.medere.fr:443",
    ]) {
      it(`${value} → refusé (différent de new URL(v).origin)`, () => {
        const error = errorOf(() => parseEnv({ ...validRaw(), APP_ORIGIN: value }));
        expect(error.message).toContain("APP_ORIGIN");
      });
    }
  });

  describe("APP_ORIGIN : protocole selon VERCEL_ENV", () => {
    it("https://kpi-marketing.medere.fr avec VERCEL_ENV=production → OK", () => {
      const env = parseEnv({ ...validRaw(), VERCEL_ENV: "production" });
      expect(env.APP_ORIGIN).toBe("https://kpi-marketing.medere.fr");
    });

    for (const VERCEL_ENV of ["production", "preview", "development"]) {
      it(`http://localhost:3000 avec VERCEL_ENV=${VERCEL_ENV} → refusé`, () => {
        const error = errorOf(() =>
          parseEnv({ ...validRaw(), VERCEL_ENV, APP_ORIGIN: "http://localhost:3000" }),
        );
        expect(error.message).toContain("APP_ORIGIN");
      });
    }

    it("http://localhost:3000 sans VERCEL_ENV et NODE_ENV=production → OK", () => {
      const env = parseEnv({
        ...validRaw(),
        VERCEL_ENV: undefined,
        NODE_ENV: "production",
        APP_ORIGIN: "http://localhost:3000",
      });
      expect(env.APP_ORIGIN).toBe("http://localhost:3000");
    });

    it("http://127.0.0.1:3000 sans VERCEL_ENV → OK", () => {
      const env = parseEnv({
        ...validRaw(),
        VERCEL_ENV: undefined,
        APP_ORIGIN: "http://127.0.0.1:3000",
      });
      expect(env.APP_ORIGIN).toBe("http://127.0.0.1:3000");
    });

    it("VERCEL_ENV vide est traité comme absent", () => {
      const env = parseEnv({ ...validRaw(), VERCEL_ENV: "", APP_ORIGIN: "http://localhost:3000" });
      expect(env.APP_ORIGIN).toBe("http://localhost:3000");
    });

    it("https sans VERCEL_ENV → OK", () => {
      const env = parseEnv({ ...validRaw(), VERCEL_ENV: undefined });
      expect(env.APP_ORIGIN).toBe("https://kpi-marketing.medere.fr");
    });

    for (const value of ["http://evil.io", "http://localhost.evil.io", "http://10.0.0.1:3000"]) {
      it(`${value} sans VERCEL_ENV → refusé`, () => {
        const error = errorOf(() =>
          parseEnv({ ...validRaw(), VERCEL_ENV: undefined, APP_ORIGIN: value }),
        );
        expect(error.message).toContain("APP_ORIGIN");
      });
    }

    it("protocole autre que http/https → refusé", () => {
      const error = errorOf(() =>
        parseEnv({ ...validRaw(), VERCEL_ENV: undefined, APP_ORIGIN: "ftp://localhost" }),
      );
      expect(error.message).toContain("APP_ORIGIN");
    });
  });
});

describe("getEnv", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.resetModules();
  });

  async function freshGetEnv() {
    vi.resetModules();
    const mod = await import("@/lib/security/env");
    return mod.getEnv;
  }

  it("lit process.env et mémoïse le résultat", async () => {
    for (const [name, value] of Object.entries(validRaw())) {
      vi.stubEnv(name, value);
    }
    const getEnv = await freshGetEnv();
    const first = getEnv();
    expect(first.APP_ORIGIN).toBe("https://kpi-marketing.medere.fr");

    vi.stubEnv("APP_ORIGIN", "https://autre.medere.fr");
    const second = getEnv();
    expect(second).toBe(first);
    expect(second.APP_ORIGIN).toBe("https://kpi-marketing.medere.fr");
  });

  it("lève EnvError si process.env est incomplet", async () => {
    for (const [name, value] of Object.entries(validRaw())) {
      vi.stubEnv(name, value);
    }
    vi.stubEnv("PII_PEPPER", "");
    const getEnv = await freshGetEnv();
    expect(() => getEnv()).toThrow(/PII_PEPPER/);
  });
});
