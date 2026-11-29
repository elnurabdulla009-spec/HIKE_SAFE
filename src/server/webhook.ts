// Telegram webhook (Edge Function `telegram-webhook`): links a trusted contact's Telegram chat.
// The contact opens t.me/<bot>?start=<code> from the hiker and taps Start; Telegram sends us "/start <code>".
import { parseStartCode, type Messenger } from './telegram.ts';

export interface LinkStore {
  findContactByCode(code: string): Promise<{ id: string; userId: string; name: string } | null>;
  linkChat(contactId: string, chatId: number): Promise<void>;
  /** Disconnects every contact that uses this chat. Returns how many. */
  unlinkChat(chatId: number): Promise<number>;
  hikerName(userId: string): Promise<string>;
}

export const BOT_TEXT = {
  help:
    'This is the HIKE SAFE alert bot. To become someone\'s trusted contact, open the link they sent you from the ' +
    'HIKE SAFE app and tap Start. Send /stop to stop receiving alerts.',
  invalid: 'This link is not valid (it may be old). Ask your hiker to send you the link again from the HIKE SAFE app.',
  linked: (hiker: string, contact: string) =>
    `Hi ${contact}! You are now ${hiker}'s trusted contact in HIKE SAFE. If ${hiker} does not come back on time ` +
    'or presses SOS, you will get a message here with the last known location. HIKE SAFE does not call 112: ' +
    'if you think someone is in danger, call 112 yourself. Send /stop to stop these alerts.',
  stopped: 'Done. You will not receive HIKE SAFE alerts in this chat anymore.',
};

/** Handles one Telegram update. Unknown updates are ignored (Telegram only needs a 200). */
export async function handleTelegramUpdate(update: unknown, store: LinkStore, bot: Messenger): Promise<void> {
  const message = (update as { message?: { chat?: { id?: unknown; type?: unknown }; text?: unknown } } | null)?.message;
  const chatId = message?.chat?.id;
  const text = message?.text;
  // Private chats only: alerts must not land in a group by accident.
  if (typeof chatId !== 'number' || typeof text !== 'string' || message?.chat?.type !== 'private') return;

  if (/^\/stop(@\w+)?\s*$/.test(text.trim())) {
    await store.unlinkChat(chatId);
    await bot.sendMessage(chatId, BOT_TEXT.stopped);
    return;
  }

  if (!text.trim().startsWith('/start')) {
    await bot.sendMessage(chatId, BOT_TEXT.help);
    return;
  }

  const code = parseStartCode(text);
  const contact = code ? await store.findContactByCode(code) : null;
  if (!contact) {
    await bot.sendMessage(chatId, code ? BOT_TEXT.invalid : BOT_TEXT.help);
    return;
  }
  await store.linkChat(contact.id, chatId);
  await bot.sendMessage(chatId, BOT_TEXT.linked(await store.hikerName(contact.userId), contact.name));
}
