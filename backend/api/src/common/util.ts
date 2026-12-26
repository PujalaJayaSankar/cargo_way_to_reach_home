import { createHmac, randomBytes, randomInt, randomUUID, timingSafeEqual, createHash } from 'node:crypto';

export function newId(prefix: string): string {
  return `${prefix}_${randomUUID().replace(/-/g, '')}`;
}

export function nowIso(): string {
  return new Date().toISOString();
}

export function addSeconds(iso: string, seconds: number): string {
  return new Date(new Date(iso).getTime() + seconds * 1000).toISOString();
}

export function addHours(iso: string, hours: number): string {
  return addSeconds(iso, hours * 3600);
}

export function secondsBetween(fromIso: string, toIso: string): number {
  return Math.floor((new Date(toIso).getTime() - new Date(fromIso).getTime()) / 1000);
}

export function minutesBetween(fromIso: string, toIso: string): number {
  return secondsBetween(fromIso, toIso) / 60;
}

export function moneyToCents(value: string | number): number {
  const n = typeof value === 'number' ? value : Number(value);
  if (!Number.isFinite(n) || n < 0) throw new Error('Invalid money value');
  return Math.round(n * 100);
}

export function centsToMoney(cents: number): string {
  return (cents / 100).toFixed(2);
}

export function round2(n: number): number {
  return Math.round(n * 100) / 100;
}

/** Haversine distance in km. Used as the distance fallback when no Maps provider is configured. */
export function haversineKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const R = 6371;
  const toRad = (d: number) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLng = toRad(lng2 - lng1);
  const a =
    Math.sin(dLat / 2) ** 2 +
    Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLng / 2) ** 2;
  return 2 * R * Math.asin(Math.min(1, Math.sqrt(a)));
}

/** Road distance fallback: straight-line distance times a fixed road factor (TRD 3.2). */
export function roadDistanceKm(lat1: number, lng1: number, lat2: number, lng2: number): number {
  const d = round2(haversineKm(lat1, lng1, lat2, lng2) * 1.35);
  return Math.max(0.1, d);
}

export function sha256Hex(value: string): string {
  return createHash('sha256').update(value).digest('hex');
}

export function hmacSign(value: string, secret: string): string {
  return createHmac('sha256', secret).update(value).digest('base64url');
}

export function hmacVerify(value: string, signature: string, secret: string): boolean {
  const expected = Buffer.from(hmacSign(value, secret));
  const given = Buffer.from(signature);
  if (expected.length !== given.length) return false;
  return timingSafeEqual(expected, given);
}

export function randomToken(bytes = 24): string {
  return randomBytes(bytes).toString('base64url');
}

export function sixDigitCode(): string {
  return String(randomInt(0, 1_000_000)).padStart(6, '0');
}

export function parseJson<T>(raw: string | null | undefined, fallback: T): T {
  if (!raw) return fallback;
  try {
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}
