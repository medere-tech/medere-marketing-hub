import "server-only";

import type { z } from "zod";

/** Taille maximale d'un corps de requête JSON des routes d'authentification. */
export const MAX_BODY_BYTES = 2048;

/** Réponse JSON, jamais mise en cache. */
export function jsonResponse(
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): Response {
  return Response.json(body, { status, headers: { ...headers, "Cache-Control": "no-store" } });
}

export type JsonBodyResult<T> = { ok: true; data: T } | { ok: false; response: Response };

function refuse(status: number, message: string): { ok: false; response: Response } {
  return { ok: false, response: jsonResponse(status, { message }) };
}

/** Lit au plus `max` octets ; `null` dès que le corps les dépasse (lecture interrompue). */
async function readCapped(request: Request, max: number): Promise<Uint8Array | null> {
  if (request.body === null) return new Uint8Array();
  const reader = request.body.getReader();
  const chunks: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) break;
    total += value.byteLength;
    if (total > max) {
      await reader.cancel();
      return null;
    }
    chunks.push(value);
  }
  const bytes = new Uint8Array(total);
  let offset = 0;
  for (const chunk of chunks) {
    bytes.set(chunk, offset);
    offset += chunk.byteLength;
  }
  return bytes;
}

/**
 * Corps JSON d'une route, contrôlé avant usage :
 * - `Content-Type` `application/json` (paramètres comme `charset` tolérés), sinon 415 ;
 * - `Content-Length` déclaré > `maxBytes` (2 Ko par défaut) → 413 sans lecture ; longueur réellement
 *   lue > `maxBytes` → 413 ;
 * - UTF-8 invalide, JSON invalide ou schéma Zod refusé → 400.
 * Messages génériques, `Cache-Control: no-store`.
 */
export async function readJsonBody<T>(
  request: Request,
  schema: z.ZodType<T>,
  options: { maxBytes?: number } = {},
): Promise<JsonBodyResult<T>> {
  const maxBytes = options.maxBytes ?? MAX_BODY_BYTES;
  const mediaType = (request.headers.get("content-type") ?? "").split(";")[0]?.trim().toLowerCase();
  if (mediaType !== "application/json") {
    return refuse(415, "Type de contenu non pris en charge.");
  }
  const declared = Number(request.headers.get("content-length") ?? "0");
  if (declared > maxBytes) return refuse(413, "Requête trop volumineuse.");

  const bytes = await readCapped(request, maxBytes);
  if (bytes === null) return refuse(413, "Requête trop volumineuse.");

  let parsed: unknown;
  try {
    parsed = JSON.parse(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
  } catch {
    return refuse(400, "Requête invalide.");
  }
  const result = schema.safeParse(parsed);
  if (!result.success) return refuse(400, "Requête invalide.");
  return { ok: true, data: result.data };
}
