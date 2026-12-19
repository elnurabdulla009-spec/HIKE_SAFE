import type { Session } from '../data/api.ts';

/**
 * The hiker's name as contacts see it, the same rule as the server's Telegram alert
 * (src/server/rest.ts): profile name, else the email's first part, capitalised.
 */
export function hikerName(s: Session | null): string | null {
  const raw = s?.displayName?.trim() || s?.email.split('@')[0] || '';
  return raw ? raw.charAt(0).toUpperCase() + raw.slice(1) : null;
}
