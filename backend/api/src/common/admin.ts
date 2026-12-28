/** The single staff admin account. Env values can override the defaults. */
export const DEFAULT_ADMIN_PHONE = '+917995807245';
export const DEFAULT_ADMIN_NAME = 'Rafi';

/** Clean a phone number for the admin account. A 10-digit Indian number gets +91. */
export function cleanPhone(value: string): string {
  let v = value.trim().replace(/[\s\-().]/g, '');
  if (/^\d{10}$/.test(v)) v = '+91' + v;
  else if (/^91\d{10}$/.test(v)) v = '+' + v;
  else if (/^0\d{10}$/.test(v)) v = '+91' + v.slice(1);
  return v;
}

export function adminPhone(): string {
  return cleanPhone(process.env.ADMIN_PHONE || DEFAULT_ADMIN_PHONE);
}

export function adminName(): string {
  return (process.env.ADMIN_NAME || DEFAULT_ADMIN_NAME).trim() || DEFAULT_ADMIN_NAME;
}
