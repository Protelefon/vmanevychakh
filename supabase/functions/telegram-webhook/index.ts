// ВМаневичах — Telegram-бот для підтвердження номера телефону.
// Supabase Edge Function. Секрет: TELEGRAM_BOT_TOKEN (Edge Functions → Secrets).
// "Enforce JWT verification" має бути ВИМКНЕНО (Telegram не надсилає JWT).
// Після розгортання відкрийте .../functions/v1/telegram-webhook?setup=1 один раз.
import { createClient } from "jsr:@supabase/supabase-js@2";

const BOT_TOKEN = Deno.env.get("TELEGRAM_BOT_TOKEN") ?? "";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const sb = createClient(SUPABASE_URL, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!);
const SITE = "https://vmanevichah.com";
const TOKEN_TTL_MIN = 30;
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

// Секрет вебхука виводимо з ключа бота, щоб не зберігати ще один секрет
async function webhookSecret(): Promise<string> {
  const buf = await crypto.subtle.digest("SHA-256", new TextEncoder().encode("vm-webhook:" + BOT_TOKEN));
  return [...new Uint8Array(buf)].map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 48);
}

async function tg(method: string, body: unknown) {
  const r = await fetch(`https://api.telegram.org/bot${BOT_TOKEN}/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  return r.json();
}

const send = (chat_id: number, text: string, reply_markup?: unknown) =>
  tg("sendMessage", { chat_id, text, parse_mode: "HTML", disable_web_page_preview: true, ...(reply_markup ? { reply_markup } : {}) });

const json = (data: unknown, status = 200) =>
  new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json" } });

function prettyPhone(p: string) {
  const d = p.replace(/\D/g, "");
  return d.length === 12 && d.startsWith("380")
    ? `+380 ${d.slice(3, 5)} ${d.slice(5, 8)} ${d.slice(8, 10)} ${d.slice(10)}`
    : "+" + d;
}

Deno.serve(async (req) => {
  const url = new URL(req.url);

  // Перевірка, що функція бачить базу і ключ бота (без секретів у відповіді)
  if (req.method === "GET" && url.searchParams.get("health") === "1") {
    const { count, error } = await sb.from("phone_verifications").select("token", { count: "exact", head: true });
    return json({ db: error ? error.message : "ok", pending: count ?? null, bot_token_set: !!BOT_TOKEN });
  }

  if (!BOT_TOKEN) return json({ error: "TELEGRAM_BOT_TOKEN is not set" }, 500);

  // Одноразове налаштування вебхука
  if (req.method === "GET" && url.searchParams.get("setup") === "1") {
    const hook = `${SUPABASE_URL}/functions/v1/telegram-webhook`;
    const res = await tg("setWebhook", {
      url: hook,
      secret_token: await webhookSecret(),
      allowed_updates: ["message"],
      drop_pending_updates: true,
    });
    const me = await tg("getMe", {});
    return json({ webhook: res, bot: me?.result?.username ?? null });
  }

  if (req.method !== "POST") return json({ ok: true });
  if (req.headers.get("x-telegram-bot-api-secret-token") !== (await webhookSecret())) {
    return json({ error: "forbidden" }, 401);
  }

  try {
    const update = await req.json();
    const msg = update?.message;
    if (!msg || msg.chat?.type !== "private") return json({ ok: true });
    const chatId: number = msg.chat.id;

    // 1) Перехід із сайту: /start <токен>
    if (typeof msg.text === "string" && msg.text.startsWith("/start")) {
      const token = msg.text.split(/\s+/)[1] ?? "";
      if (!UUID_RE.test(token)) {
        await send(chatId,
          `Вітаю! Це бот сайту <b>ВМаневичах</b>.\n\nЩоб підтвердити номер, зайдіть на ${SITE}, відкрийте «Моє» і натисніть «Підтвердити номер через Telegram».`);
        return json({ ok: true });
      }
      const { data: v } = await sb.from("phone_verifications")
        .select("token, used_at, created_at").eq("token", token).maybeSingle();
      const expired = !v || v.used_at ||
        Date.now() - new Date(v.created_at).getTime() > TOKEN_TTL_MIN * 60_000;
      if (expired) {
        await send(chatId, `Посилання застаріло. Поверніться на ${SITE} і натисніть «Підтвердити номер» ще раз.`);
        return json({ ok: true });
      }
      await sb.from("phone_verifications").update({ chat_id: chatId }).eq("token", token);
      await send(chatId,
        "Щоб підтвердити свій номер для <b>ВМаневичах</b>, натисніть кнопку <b>«📱 Поділитися номером»</b> внизу.",
        {
          keyboard: [[{ text: "📱 Поділитися номером", request_contact: true }]],
          resize_keyboard: true,
          one_time_keyboard: true,
        });
      return json({ ok: true });
    }

    // 2) Людина поділилася контактом
    if (msg.contact) {
      if (msg.contact.user_id !== msg.from?.id) {
        await send(chatId, "Будь ласка, надішліть <b>свій</b> номер кнопкою «📱 Поділитися номером», а не чужий контакт.");
        return json({ ok: true });
      }
      const since = new Date(Date.now() - TOKEN_TTL_MIN * 60_000).toISOString();
      const { data: v } = await sb.from("phone_verifications")
        .select("token, user_id").eq("chat_id", chatId).is("used_at", null).gte("created_at", since)
        .order("created_at", { ascending: false }).limit(1).maybeSingle();
      if (!v) {
        await send(chatId, `Спершу відкрийте бота з сайту: ${SITE} → «Моє» → «Підтвердити номер через Telegram».`,
          { remove_keyboard: true });
        return json({ ok: true });
      }

      const phone = "+" + String(msg.contact.phone_number).replace(/\D/g, "");
      const { data: other } = await sb.from("profiles").select("id")
        .eq("phone", phone).not("phone_verified_at", "is", null).neq("id", v.user_id).limit(1);
      if (other && other.length) {
        await send(chatId,
          "Цей номер уже підтверджено в іншому акаунті ВМаневичах. Увійдіть на сайт тим акаунтом Google, яким користувалися раніше, або напишіть адміністратору.",
          { remove_keyboard: true });
        return json({ ok: true });
      }

      const { error } = await sb.from("profiles").update({
        phone,
        phone_verified_at: new Date().toISOString(),
        telegram_id: msg.from.id,
      }).eq("id", v.user_id);
      if (error) throw error;
      await sb.from("phone_verifications").update({ used_at: new Date().toISOString() }).eq("token", v.token);

      await send(chatId,
        `✅ Номер <b>${prettyPhone(phone)}</b> підтверджено!\n\nПоверніться на сайт — тепер можна подавати оголошення:\n${SITE}`,
        { remove_keyboard: true });
      return json({ ok: true });
    }

    await send(chatId, `Цей бот лише підтверджує номер для ${SITE}. Відкрийте його з сайту через «Моє» → «Підтвердити номер».`);
  } catch (e) {
    console.error(e);
  }
  return json({ ok: true });
});
