// Kazakhstan phone numbers: +7 and 10 digits, e.g. +77011234567.
// Pure functions (no React) so they are unit-tested and shared by the screens.

export const KZ_PHONE_LENGTH = 12; // "+7" + 10 digits

/**
 * Cleans what the user typed into the "+7XXXXXXXXXX" shape while they type.
 * - keeps digits only, always starts with +7
 * - a local "8 701 ..." becomes "+7 701 ..."
 * - stops at 10 digits after +7, so the number cannot get too long
 */
export function formatKzPhoneInput(raw: string): string {
  const trimmed = raw.trim();
  let digits = trimmed.replace(/\D/g, '');
  if (trimmed.startsWith('+')) {
    // "+7..." → the digits after the country code.
    if (digits.startsWith('7')) digits = digits.slice(1);
  } else if (digits.startsWith('8')) {
    // Local format: 8 701 123 45 67.
    digits = digits.slice(1);
  } else if (digits.startsWith('7') && digits.length >= 11) {
    // Country code typed without "+": 7 701 123 45 67.
    digits = digits.slice(1);
  }
  return '+7' + digits.slice(0, 10);
}

/** True only for a complete Kazakhstan-style number: +7 and exactly 10 digits. */
export function isKzPhone(phone: string): boolean {
  return /^\+7\d{10}$/.test(phone);
}
