/** Indian formats, identical to the frontend (`jsk-fe/src/lib/validation/patterns.ts`). */
export const MOBILE = /^[6-9]\d{9}$/;
export const AADHAAR = /^[2-9]\d{11}$/;
export const PAN = /^[A-Z]{5}[0-9]{4}[A-Z]$/;
export const IFSC = /^[A-Z]{4}0[A-Z0-9]{6}$/;
export const PIN_CODE = /^[1-9][0-9]{5}$/;
export const USERNAME = /^[a-z][a-z0-9._]{2,19}$/;

/** "krishna.v@jsk.local" → "k•••@jsk.local" */
export function maskEmail(email: string): string {
  const [user, domain] = email.split('@');
  return `${user.slice(0, 1)}•••@${domain}`;
}
