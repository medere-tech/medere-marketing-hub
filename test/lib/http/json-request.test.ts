import { describe, expect, it } from "vitest";
import { z } from "zod";

import { jsonResponse, MAX_BODY_BYTES, readJsonBody } from "@/lib/http/json-request";

const Schema = z.strictObject({ email: z.string().max(254) });

function post(body: BodyInit | null, headers: Record<string, string> = {}): Request {
  return new Request("https://app.example.invalid/api", {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body,
  });
}

async function expectRefused(request: Request, status: number) {
  const result = await readJsonBody(request, Schema);
  expect(result.ok).toBe(false);
  if (result.ok) return;
  expect(result.response.status).toBe(status);
  expect(result.response.headers.get("cache-control")).toBe("no-store");
  return (await result.response.json()) as unknown;
}

describe("jsonResponse", () => {
  it("JSON + Cache-Control: no-store + en-têtes supplémentaires", async () => {
    const response = jsonResponse(429, { message: "x" }, { "Retry-After": "60" });

    expect(response.status).toBe(429);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(response.headers.get("retry-after")).toBe("60");
    expect(response.headers.get("content-type")).toContain("application/json");
    expect(await response.json()).toEqual({ message: "x" });
  });
});

describe("readJsonBody", () => {
  it("corps valide → données typées", async () => {
    expect(MAX_BODY_BYTES).toBe(2048);
    expect(
      await readJsonBody(post(JSON.stringify({ email: "x@example.invalid" })), Schema),
    ).toEqual({ ok: true, data: { email: "x@example.invalid" } });
  });

  it("Content-Type avec charset accepté", async () => {
    const request = post(JSON.stringify({ email: "x" }), {
      "content-type": "application/json; charset=utf-8",
    });

    expect((await readJsonBody(request, Schema)).ok).toBe(true);
  });

  it.each([
    ["absent", null],
    ["texte", "text/plain"],
    ["formulaire", "application/x-www-form-urlencoded"],
    ["préfixe trompeur", "application/jsonx"],
  ])("Content-Type %s → 415 générique", async (_label, type) => {
    const headers: Record<string, string> = {};
    const request = new Request("https://app.example.invalid/api", {
      method: "POST",
      headers: type === null ? headers : { "content-type": type },
      body: new Blob([JSON.stringify({ email: "x" })]),
    });

    expect(await expectRefused(request, 415)).toEqual({
      message: "Type de contenu non pris en charge.",
    });
  });

  it("Content-Length déclaré > 2 Ko → 413 avant toute lecture", async () => {
    const request = post(JSON.stringify({ email: "x" }), { "content-length": "4096" });

    expect(await expectRefused(request, 413)).toEqual({ message: "Requête trop volumineuse." });
    expect(request.bodyUsed).toBe(false);
  });

  it("corps réel > 2 Ko sans Content-Length fiable → 413 (longueur lue contrôlée)", async () => {
    const big = JSON.stringify({ email: "x".repeat(3000) });
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const bytes = new TextEncoder().encode(big);
        for (let i = 0; i < bytes.length; i += 512) controller.enqueue(bytes.slice(i, i + 512));
        controller.close();
      },
    });
    const request = new Request("https://app.example.invalid/api", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: stream,
      duplex: "half",
    } as RequestInit);

    await expectRefused(request, 413);
  });

  it("exactement 2 Ko → accepté par la lecture (puis validé par Zod)", async () => {
    const padding = 2048 - JSON.stringify({ email: "" }).length;
    const body = JSON.stringify({ email: "x".repeat(padding) });
    expect(new TextEncoder().encode(body).length).toBe(2048);

    // 2048 caractères dépassent la limite Zod de 254 : 400, et non 413.
    await expectRefused(post(body), 400);
  });

  it.each<[string, BodyInit | null]>([
    ["JSON invalide", "{pas du json"],
    ["corps vide", null],
    ["clé en plus", JSON.stringify({ email: "x", extra: 1 })],
    ["email trop long", JSON.stringify({ email: "x".repeat(255) })],
    ["email absent", JSON.stringify({})],
    ["tableau", JSON.stringify([{ email: "x" }])],
    ["UTF-8 invalide", new Uint8Array([0x7b, 0xff, 0x7d])],
  ])("%s → 400 générique", async (_label, body) => {
    expect(await expectRefused(post(body), 400)).toEqual({ message: "Requête invalide." });
  });
});

describe("readJsonBody : maxBytes", () => {
  const Credential = z.strictObject({ credential: z.string().max(4096) });

  it("maxBytes 4096 : corps de 3 Ko accepté (refusé avec la limite par défaut)", async () => {
    const body = JSON.stringify({ credential: "x".repeat(3000) });

    expect((await readJsonBody(post(body), Credential, { maxBytes: 4096 })).ok).toBe(true);
    expect((await readJsonBody(post(body), Credential)).ok).toBe(false);
  });

  it("maxBytes 4096 : Content-Length déclaré 4097 → 413 sans lecture", async () => {
    const request = post(JSON.stringify({ credential: "x" }), { "content-length": "4097" });

    const result = await readJsonBody(request, Credential, { maxBytes: 4096 });

    expect(result.ok ? 0 : result.response.status).toBe(413);
    expect(request.bodyUsed).toBe(false);
  });

  it("maxBytes 4096 : corps réel de 4097 octets → 413", async () => {
    const padding = 4097 - JSON.stringify({ credential: "" }).length;
    const body = JSON.stringify({ credential: "x".repeat(padding) });
    expect(new TextEncoder().encode(body).length).toBe(4097);

    const result = await readJsonBody(post(body), Credential, { maxBytes: 4096 });

    expect(result.ok ? 0 : result.response.status).toBe(413);
  });
});
