import { createHash, createHmac, randomBytes, randomInt, timingSafeEqual } from "node:crypto";

/** Jeton aléatoire de 32 octets (256 bits), encodé en base64url. */
export function generateToken(): string {
  return randomBytes(32).toString("base64url");
}

export function sha256Hex(value: string): string {
  return createHash("sha256").update(value, "utf8").digest("hex");
}

/** HMAC-SHA256 hexadécimal. */
export function hmacHex(secret: string, value: string): string {
  return createHmac("sha256", secret).update(value, "utf8").digest("hex");
}

/** Code à 6 chiffres, aléatoire cryptographique, complété à gauche par des zéros. */
export function generateOtp(): string {
  return randomInt(0, 1_000_000).toString().padStart(6, "0");
}

/** Comparaison à temps constant ; `false` si les longueurs diffèrent. */
export function safeEqualHex(a: string, b: string): boolean {
  const left = Buffer.from(a, "utf8");
  const right = Buffer.from(b, "utf8");
  if (left.length !== right.length) return false;
  return timingSafeEqual(left, right);
}
