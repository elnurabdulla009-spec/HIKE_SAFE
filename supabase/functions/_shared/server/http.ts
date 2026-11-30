// HTTP entry points of the two Edge Functions: check the shared secret, wire real dependencies, run.
// Secrets come from the environment (supabase secrets set ...). They are never logged or returned.
import { runNotifyJob } from './notify.ts';
import { postgrestLinkStore, postgrestNotifyStore, restClient } from './rest.ts';
import { telegramBot } from './telegram.ts';
import { handleTelegramUpdate } from './webhook.ts';

type Env = (key: string) => string | undefined;
type FetchFn = typeof fetch;

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });

/** Compares secrets without leaking their length/prefix through timing. */
export function sameSecret(given: string | null, expected: string | undefined): boolean {
  if (!given || !expected) return false;
  let diff = given.length ^ expected.length;
  for (let i = 0; i < Math.max(given.length, expected.length); i++) {
    diff |= (given.charCodeAt(i) || 0) ^ (expected.charCodeAt(i) || 0);
  }
  return diff === 0;
}

function deps(env: Env, fetchFn: FetchFn) {
  const url = env('SUPABASE_URL');
  const key = env('SUPABASE_SERVICE_ROLE_KEY');
  const token = env('TELEGRAM_BOT_TOKEN');
  if (!url || !key || !token) return null;
  return { rest: restClient(url, key, fetchFn), bot: telegramBot(token, fetchFn) };
}

/** POST /functions/v1/notify-contacts — called by pg_cron with "Authorization: Bearer <NOTIFY_SECRET>". */
export async function notifyHttp(req: Request, env: Env, fetchFn: FetchFn, now = Date.now()): Promise<Response> {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  const auth = req.headers.get('authorization')?.replace(/^Bearer\s+/i, '') ?? null;
  if (!sameSecret(auth, env('NOTIFY_SECRET'))) return json({ error: 'unauthorized' }, 401);
  const d = deps(env, fetchFn);
  if (!d) return json({ error: 'server not configured' }, 500);
  try {
    return json(await runNotifyJob(postgrestNotifyStore(d.rest), d.bot, now));
  } catch (e) {
    console.error('notify-contacts failed:', e instanceof Error ? e.message : String(e));
    return json({ error: 'notify job failed' }, 500);
  }
}

/** POST /functions/v1/telegram-webhook — Telegram sends "X-Telegram-Bot-Api-Secret-Token: <TELEGRAM_WEBHOOK_SECRET>". */
export async function webhookHttp(req: Request, env: Env, fetchFn: FetchFn): Promise<Response> {
  if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405);
  if (!sameSecret(req.headers.get('x-telegram-bot-api-secret-token'), env('TELEGRAM_WEBHOOK_SECRET'))) {
    return json({ error: 'unauthorized' }, 401);
  }
  const d = deps(env, fetchFn);
  if (!d) return json({ error: 'server not configured' }, 500);
  const update = await req.json().catch(() => null);
  try {
    await handleTelegramUpdate(update, postgrestLinkStore(d.rest), d.bot);
  } catch (e) {
    console.error('telegram-webhook failed:', e instanceof Error ? e.message : String(e));
  }
  return json({ ok: true }); // always 200, so Telegram does not resend the same update forever
}
