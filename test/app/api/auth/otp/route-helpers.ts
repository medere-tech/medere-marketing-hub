/** Environnement fictif des tests de routes (aucune valeur réelle, aucune lecture de .env.local). */
export const TEST_ENV = {
  APP_ORIGIN: "https://app.example.invalid",
  PII_PEPPER: "p".repeat(32),
  RESEND_API_KEY: "re_cleDeTestFictive123",
  RESEND_FROM: "Expéditeur de test <codes@example.invalid>",
  UPSTASH_REDIS_REST_URL: "https://upstash.example.invalid",
  UPSTASH_REDIS_REST_TOKEN: "jeton-upstash-de-test",
};

/** Requête POST de même origine, JSON, depuis une IP de documentation. */
export function postJson(
  path: string,
  body: unknown,
  headers: Record<string, string> = {},
): Request {
  return new Request(`${TEST_ENV.APP_ORIGIN}${path}`, {
    method: "POST",
    headers: {
      origin: TEST_ENV.APP_ORIGIN,
      "content-type": "application/json",
      "x-real-ip": "192.0.2.10",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}
