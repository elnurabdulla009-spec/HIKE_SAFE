// Edge Function: sends alerts / "back safe" messages to trusted contacts on Telegram.
// Called every minute by pg_cron with "Authorization: Bearer <NOTIFY_SECRET>" (see README → Telegram alerts).
// Deploy: supabase functions deploy notify-contacts --no-verify-jwt   (it checks its own secret)
import { notifyHttp } from '../_shared/server/http.ts';

Deno.serve((req) => notifyHttp(req, (key) => Deno.env.get(key), fetch));
