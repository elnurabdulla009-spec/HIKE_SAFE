// Telegram webhook (Edge Function `telegram-webhook`): links a trusted contact's Telegram chat.
// The contact opens t.me/<bot>?start=<code> from the hiker and taps Start; Telegram sends us "/start <code>".
import type { AlertLang } from '../domain/contactMessage.ts';
import { parseStartCode, type Messenger } from './telegram.ts';

export interface LinkStore {
  findContactByCode(code: string): Promise<{ id: string; userId: string; name: string } | null>;
  linkChat(contactId: string, chatId: number): Promise<void>;
  /** Disconnects every contact that uses this chat. Returns how many. */
  unlinkChat(chatId: number): Promise<number>;
  /** The hiker's name and app language (the welcome is written in the hiker's language, like the alerts). */
  hiker(userId: string): Promise<{ name: string; lang: AlertLang }>;
}

type BotWords = { help: string; invalid: string; linked: (hiker: string, contact: string) => string; stopped: string };

export const BOT_TEXTS: Record<AlertLang, BotWords> = {
  en: {
    help:
      'This is the HIKE SAFE alert bot. To become someone\'s trusted contact, open the link they sent you from the ' +
      'HIKE SAFE app and tap Start. Send /stop to stop receiving alerts.',
    invalid: 'This link is not valid (it may be old). Ask your hiker to send you the link again from the HIKE SAFE app.',
    linked: (hiker, contact) =>
      `Hi ${contact}! You are now ${hiker}'s trusted contact in HIKE SAFE. If ${hiker} does not come back on time ` +
      'or presses SOS, you will get a message here with the last known location. HIKE SAFE does not call 112: ' +
      'if you think someone is in danger, call 112 yourself. Send /stop to stop these alerts.',
    stopped: 'Done. You will not receive HIKE SAFE alerts in this chat anymore.',
  },
  ru: {
    help:
      'Это бот тревог HIKE SAFE. Чтобы стать доверенным контактом, откройте ссылку, которую вам прислали из приложения ' +
      'HIKE SAFE, и нажмите Start. Отправьте /stop, чтобы больше не получать тревоги.',
    invalid: 'Эта ссылка недействительна (возможно, устарела). Попросите прислать её ещё раз из приложения HIKE SAFE.',
    linked: (hiker, contact) =>
      `Здравствуйте, ${contact}! Теперь вы доверенный контакт ${hiker} в HIKE SAFE. Если ${hiker} не вернётся вовремя ` +
      'или нажмёт SOS, сюда придёт сообщение с последним известным местоположением. HIKE SAFE не звонит в 112: ' +
      'если считаете, что человек в опасности, звоните 112 сами. Отправьте /stop, чтобы отключить тревоги.',
    stopped: 'Готово. В этот чат больше не будут приходить тревоги HIKE SAFE.',
  },
  kk: {
    help:
      'Бұл — HIKE SAFE дабыл боты. Сенімді адам болу үшін HIKE SAFE қосымшасынан жіберілген сілтемені ашып, ' +
      'Start басыңыз. Дабылдарды тоқтату үшін /stop жіберіңіз.',
    invalid: 'Бұл сілтеме жарамсыз (ескірген болуы мүмкін). HIKE SAFE қосымшасынан қайта жіберуін сұраңыз.',
    linked: (hiker, contact) =>
      `Сәлеметсіз бе, ${contact}! Енді сіз HIKE SAFE-те ${hiker} үшін сенімді адамсыз. ${hiker} уақытында оралмаса ` +
      'немесе SOS басса, осында соңғы белгілі орны бар хабар келеді. HIKE SAFE 112-ге өзі қоңырау шалмайды: ' +
      'адам қауіпте деп ойласаңыз, 112-ге өзіңіз қоңырау шалыңыз. Дабылдарды тоқтату үшін /stop жіберіңіз.',
    stopped: 'Дайын. Бұл чатқа енді HIKE SAFE дабылдары келмейді.',
  },
};
/** English texts (kept for older imports). */
export const BOT_TEXT = BOT_TEXTS.en;

/** The contact's own Telegram language decides help / invalid / stop replies; unknown = English. */
const langOf = (code: unknown): AlertLang => (code === 'ru' || code === 'kk' ? code : 'en');

/** Handles one Telegram update. Unknown updates are ignored (Telegram only needs a 200). */
export async function handleTelegramUpdate(update: unknown, store: LinkStore, bot: Messenger): Promise<void> {
  const message = (update as { message?: { chat?: { id?: unknown; type?: unknown }; text?: unknown; from?: { language_code?: unknown } } } | null)?.message;
  const chatId = message?.chat?.id;
  const own = BOT_TEXTS[langOf(message?.from?.language_code)];
  const text = message?.text;
  // Private chats only: alerts must not land in a group by accident.
  if (typeof chatId !== 'number' || typeof text !== 'string' || message?.chat?.type !== 'private') return;

  if (/^\/stop(@\w+)?\s*$/.test(text.trim())) {
    await store.unlinkChat(chatId);
    await bot.sendMessage(chatId, own.stopped);
    return;
  }

  if (!text.trim().startsWith('/start')) {
    await bot.sendMessage(chatId, own.help);
    return;
  }

  const code = parseStartCode(text);
  const contact = code ? await store.findContactByCode(code) : null;
  if (!contact) {
    await bot.sendMessage(chatId, code ? own.invalid : own.help);
    return;
  }
  await store.linkChat(contact.id, chatId);
  const hiker = await store.hiker(contact.userId);
  await bot.sendMessage(chatId, BOT_TEXTS[hiker.lang].linked(hiker.name, contact.name));
}
