// Edge Function: Telegram webhook. Links a trusted contact's chat when they tap Start on the link from the app.
// Telegram calls it with "X-Telegram-Bot-Api-Secret-Token: <TELEGRAM_WEBHOOK_SECRET>" (see README → Telegram alerts).
// Deploy: supabase functions deploy telegram-webhook --no-verify-jwt   (Telegram cannot send a Supabase JWT)
import { webhookHttp } from '../_shared/server/http.ts';

Deno.serve((req) => webhookHttp(req, (key) => Deno.env.get(key), fetch));
