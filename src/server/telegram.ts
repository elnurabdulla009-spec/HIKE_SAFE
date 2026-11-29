// Telegram Bot API client and small helpers. Runs in Supabase Edge Functions (Deno) and in Node tests.
// Plain fetch, no SDK. The bot token never appears in errors or logs.

export interface Messenger {
  sendMessage(chatId: number, text: string): Promise<void>;
  sendLocation(chatId: number, lat: number, lng: number): Promise<void>;
}

type FetchFn = typeof fetch;

export function telegramBot(token: string, fetchFn: FetchFn): Messenger {
  async function call(method: string, body: Record<string, unknown>): Promise<void> {
    const res = await fetchFn(`https://api.telegram.org/bot${token}/${method}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const json = (await res.json().catch(() => null)) as { ok?: boolean; description?: string } | null;
    // Only `ok: true` counts as delivered to Telegram (RULE 04: a request is not a delivery).
    if (!json?.ok) throw new Error(`Telegram ${method} failed: ${json?.description ?? `HTTP ${res.status}`}`);
  }
  return {
    sendMessage: (chatId, text) => call('sendMessage', { chat_id: chatId, text, link_preview_options: { is_disabled: true } }),
    sendLocation: (chatId, lat, lng) => call('sendLocation', { chat_id: chatId, latitude: lat, longitude: lng }),
  };
}

/** Link codes are 32 hex chars from the database; anything else is rejected before touching the DB. */
const CODE = /^[A-Za-z0-9_-]{16,64}$/;

/** "/start <code>" (what Telegram sends after t.me/<bot>?start=<code>) → the code, else null. */
export function parseStartCode(text: string): string | null {
  const m = /^\/start(?:@\w+)?\s+(\S+)\s*$/.exec(text.trim());
  return m && CODE.test(m[1]) ? m[1] : null;
}

export function telegramStartLink(botUsername: string, code: string): string {
  return `https://t.me/${botUsername}?start=${encodeURIComponent(code)}`;
}

/** Clock time in Almaty, whatever time zone the server runs in. */
export function almatyTime(ms: number): string {
  return new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Asia/Almaty' }).format(ms);
}
