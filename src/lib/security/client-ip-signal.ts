import "server-only";

import { appendAuditLogBestEffort } from "@/lib/audit/best-effort";
import { clientIp } from "@/lib/security/rate-limit";

/** Routes qui utilisent l'IP du client pour les limites de débit. */
export type IpRoute = "otp.request" | "otp.verify" | "google.login";

/**
 * `clientIp` avec signalement : sur Vercel (`VERCEL_ENV` défini), une IP « unknown » indique un
 * en-tête absent ou inattendu (Vercel est censé poser `x-real-ip`) ; on le signale par
 * `console.error` à texte fixe et par l'audit `request.ip_unknown { route }`, en meilleur effort,
 * **sans jamais la valeur d'un en-tête**. Hors Vercel (local), « unknown » est normal.
 */
export async function clientIpFor(
  headers: Headers,
  route: IpRoute,
  now: Date,
  env: { VERCEL_ENV?: string } = { VERCEL_ENV: process.env.VERCEL_ENV },
): Promise<string> {
  const ip = clientIp(headers);
  if (ip === "unknown" && (env.VERCEL_ENV ?? "") !== "") {
    console.error("IP client absente sur Vercel.", route);
    await appendAuditLogBestEffort("request.ip_unknown", { route }, now, "ip");
  }
  return ip;
}
