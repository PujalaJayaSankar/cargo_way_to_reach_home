/**
 * PII redaction pipeline (TRD 6, PRD 4 "Data Redaction").
 *
 * The prompt given to the model, the indexed booking chunks and the stored chat
 * text all pass through here. Phone numbers, card numbers, OTP digits, precise
 * GPS coordinates and street-level addresses are removed. Booking ids, estimate
 * ids and money values are kept, because the assistant must cite them.
 */

const PHONE_INTL = /\+\d{1,3}[\s-]?\d{2,5}[\s-]?\d{3,5}[\s-]?\d{2,5}\b/g;
const PHONE_LOCAL = /\b\d{10}\b/g;
const CARD_PAN = /\b(?:\d[ -]?){13,19}\b/g;
const OTP_WITH_WORD = /\b(otp|one[\s-]?time (?:code|password)|verification code|login code)\b([^\d]{0,12})\d{4,8}\b/gi;
const GPS_PAIR = /\b-?\d{1,3}\.\d{3,}\s*,\s*-?\d{1,3}\.\d{3,}\b/g;
const STREET_ADDRESS =
  /\b\d{1,5}[\s,]+(?:[A-Za-z0-9.'-]+\s+){0,4}(?:street|st\.?|road|rd\.?|avenue|ave\.?|lane|ln\.?|block|sector|nagar|colony|layout|cross)\b/gi;

export function redactPII(input: string): string {
  if (!input) return '';
  return input
    .replace(OTP_WITH_WORD, (_m, word: string, gap: string) => `${word}${gap}[otp redacted]`)
    .replace(CARD_PAN, '[card redacted]')
    .replace(PHONE_INTL, '[phone redacted]')
    .replace(PHONE_LOCAL, '[phone redacted]')
    .replace(GPS_PAIR, '[location redacted]')
    .replace(STREET_ADDRESS, '[address redacted]');
}

/** Coarsen a coordinate to district level (about 1 km) for prompt context. */
export function coarsenCoordinate(value: number): number {
  return Math.round(value * 100) / 100;
}

/** Keep the area part of an address and drop the street line. */
export function redactAddress(address: string | null | undefined): string {
  if (!address) return 'address not shared';
  const parts = address
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean);
  if (parts.length <= 1) return redactPII(parts[0] ?? 'address not shared');
  // Drop the first (street level) part, keep city / state / country.
  return redactPII(parts.slice(1).join(', '));
}
