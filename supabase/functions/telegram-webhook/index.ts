// УМаневичах — Telegram-бот для підтвердження номера телефону.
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

const esc = (s: unknown) =>
  String(s ?? "").replace(/[&<>]/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;" }[c]!));
const clip = (s: string, n: number) => (s.length > n ? s.slice(0, n - 1) + "…" : s);
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const MESSAGE_DELAY_MS = 20_000; // якщо людина зараз у чаті й прочитала — не турбуємо

// deno-lint-ignore no-explicit-any
async function handleInternal(p: any) {
  if (p?.type === "new_message" && Number(p.message_id)) return notifyNewMessage(Number(p.message_id));
  if (p?.type === "expiring") return notifyExpiring();
  if (p?.type === "shop_reports") return sendShopReports(p.period === "last_30" ? "last_30" : "last_month", Number(p.shop_id) || null);
}

// ---------- Звіт магазинам (1-го числа за минулий місяць або за 30 днів на вимогу адміна) ----------

const fmtN = (n: unknown) => Number(n || 0).toLocaleString("uk-UA");
function fmtTime(sec: number) {
  const h = Math.floor(sec / 3600), m = Math.round((sec % 3600) / 60);
  return h ? `${h} год ${m} хв` : `${m} хв`;
}

async function sendShopReports(period: "last_month" | "last_30", onlyShop: number | null) {
  // Межі періоду за київським часом
  const now = new Date();
  let from: Date, to: Date, label: string;
  if (period === "last_month") {
    const kyiv = new Date(now.toLocaleString("en-US", { timeZone: "Europe/Kyiv" }));
    const y = kyiv.getMonth() === 0 ? kyiv.getFullYear() - 1 : kyiv.getFullYear();
    const mIdx = (kyiv.getMonth() + 11) % 12;
    from = new Date(Date.UTC(y, mIdx, 1) - 2 * 3600_000);
    to = new Date(Date.UTC(mIdx === 11 ? y + 1 : y, (mIdx + 1) % 12, 1) - 2 * 3600_000);
    label = "за " + new Date(Date.UTC(y, mIdx, 15)).toLocaleDateString("uk-UA", { month: "long", year: "numeric" });
  } else {
    to = now; from = new Date(now.getTime() - 30 * 86_400_000);
    label = "за останні 30 днів";
  }

  let q = sb.from("shops").select("id, name, slug, owner_id").eq("is_active", true);
  if (onlyShop) q = q.eq("id", onlyShop);
  const { data: shops } = await q;
  for (const shop of shops ?? []) {
    const { data: owner } = await sb.from("profiles").select("telegram_id").eq("id", shop.owner_id).maybeSingle();
    if (!owner?.telegram_id) continue;
    const { data: r } = await sb.rpc("shop_report", { p_shop_id: shop.id, p_from: from.toISOString(), p_to: to.toISOString() });
    if (!r) continue;
    const top = (r.top_views ?? []).slice(0, 5)
      .map((t: { title: string; n: number }, i: number) => `${i + 1}. ${esc(clip(t.title, 50))} — ${fmtN(t.n)}`).join("\n");
    const topPhone = (r.top_phone ?? []).slice(0, 3)
      .map((t: { title: string; n: number }) => `• ${esc(clip(t.title, 50))} — ${fmtN(t.n)}`).join("\n");
    const text =
      `📊 <b>Звіт УМаневичах для «${esc(shop.name)}»</b>\n${label}\n\n` +
      `👁 Переглядів товарів: <b>${fmtN(r.views)}</b>\n` +
      `🙋 Відвідувачів: <b>${fmtN(r.visitors)}</b>\n` +
      `📞 Натиснули на ваш номер: <b>${fmtN(r.phone)}</b>\n` +
      `💬 Написали в чат: <b>${fmtN(r.chats)}</b>\n` +
      (r.site ? `🛒 Перейшли на ваш сайт: <b>${fmtN(r.site)}</b>\n` : "") +
      `⏱ Провели часу на ваших товарах: <b>${fmtTime(Number(r.seconds) || 0)}</b>\n` +
      `📦 Товарів на сайті зараз: <b>${fmtN(r.active)}</b>\n` +
      (top ? `\n🏆 <b>Найпопулярніші товари</b>\n${top}\n` : "") +
      (topPhone ? `\n📞 <b>Частіше дзвонили щодо</b>\n${topPhone}\n` : "");
    await send(owner.telegram_id, text, { inline_keyboard: [[{ text: "Відкрити мій магазин", url: `${SITE}/?shop=${shop.slug}` }]] });
    await sleep(60);
  }
}

async function notifyNewMessage(messageId: number) {
  await sleep(MESSAGE_DELAY_MS);
  const { data: m } = await sb.from("messages")
    .select("id, conversation_id, sender_id, body, created_at, read_at").eq("id", messageId).maybeSingle();
  if (!m || m.read_at) return;

  const { data: c } = await sb.from("conversations")
    .select("id, buyer_id, seller_id, listings(title)").eq("id", m.conversation_id).maybeSingle();
  if (!c) return;
  const recipientId = m.sender_id === c.buyer_id ? c.seller_id : c.buyer_id;

  // Сповіщаємо лише про перше непрочитане: поки людина не відкрила чат, не засипаємо її
  const { count } = await sb.from("messages").select("id", { count: "exact", head: true })
    .eq("conversation_id", m.conversation_id).neq("sender_id", recipientId)
    .is("read_at", null).lt("created_at", m.created_at);
  if (count) return;

  const [{ data: to }, { data: from }] = await Promise.all([
    sb.from("profiles").select("telegram_id, notify_telegram, is_banned").eq("id", recipientId).maybeSingle(),
    sb.from("profiles").select("name").eq("id", m.sender_id).maybeSingle(),
  ]);
  if (!to?.telegram_id || !to.notify_telegram || to.is_banned) return;

  // deno-lint-ignore no-explicit-any
  const title = (c as any).listings?.title ?? "оголошення";
  await send(to.telegram_id,
    `💬 <b>${esc(from?.name || "Користувач")}</b> пише вам про «${esc(clip(title, 60))}»:\n\n${esc(clip(m.body, 300))}`,
    { inline_keyboard: [[{ text: "Відповісти на сайті", url: `${SITE}/chats.html?c=${c.id}` }]] });
}

async function notifyExpiring() {
  const soon = new Date(Date.now() + 3 * 86_400_000).toISOString();
  const { data: rows } = await sb.from("listings")
    .select("id, title, expires_at, user_id")
    .eq("status", "active").is("expiry_notified_at", null)
    .lte("expires_at", soon).gt("expires_at", new Date().toISOString())
    .limit(500);
  for (const l of rows ?? []) {
    const { data: u } = await sb.from("profiles").select("telegram_id, notify_telegram").eq("id", l.user_id).maybeSingle();
    if (u?.telegram_id && u.notify_telegram) {
      const date = new Date(l.expires_at).toLocaleDateString("uk-UA", { day: "numeric", month: "long", timeZone: "Europe/Kyiv" });
      await send(u.telegram_id,
        `⏳ Ваше оголошення «${esc(clip(l.title, 60))}» зникне з сайту <b>${date}</b>.\n\nЯкщо ще актуально — натисніть «Продовжити» на сторінці оголошення.`,
        { inline_keyboard: [[{ text: "Продовжити на 60 днів", url: `${SITE}/listing.html?id=${l.id}` }]] });
      await sleep(60); // не перевищувати ліміти Telegram
    }
    await sb.from("listings").update({ expiry_notified_at: new Date().toISOString() }).eq("id", l.id);
  }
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

  // Виклики від самої бази (нове повідомлення, нагадування про термін)
  const internal = req.headers.get("x-vm-internal");
  if (internal) {
    const { data: s } = await sb.from("app_internal").select("value").eq("key", "notify_secret").maybeSingle();
    if (!s?.value || internal !== s.value) return json({ error: "forbidden" }, 401);
    const payload = await req.json().catch(() => ({}));
    const task = handleInternal(payload).catch((e) => console.error("internal", e));
    // відповідаємо базі одразу, а сповіщення доробляємо у фоні
    // deno-lint-ignore no-explicit-any
    const rt = (globalThis as any).EdgeRuntime;
    if (rt?.waitUntil) rt.waitUntil(task); else await task;
    return json({ ok: true });
  }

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
          `Вітаю! Це бот сайту <b>УМаневичах</b>. Тут приходять сповіщення про нові повідомлення в чатах.\n\nЩоб підтвердити номер, зайдіть на ${SITE}, відкрийте «Моє» і натисніть «Підтвердити номер через Telegram».`);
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
        "Щоб підтвердити свій номер для <b>УМаневичах</b>, натисніть кнопку <b>«📱 Поділитися номером»</b> внизу.",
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
          "Цей номер уже підтверджено в іншому акаунті УМаневичах. Увійдіть на сайт тим акаунтом Google, яким користувалися раніше, або напишіть адміністратору.",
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
        `✅ Номер <b>${prettyPhone(phone)}</b> підтверджено!\n\nПоверніться на сайт — тепер можна подавати оголошення:\n${SITE}\n\nСюди ж приходитимуть сповіщення про нові повідомлення від покупців.`,
        { remove_keyboard: true });
      return json({ ok: true });
    }

    await send(chatId, `Цей бот підтверджує номер і надсилає сповіщення з ${SITE}. Відповідати на повідомлення потрібно на сайті — натисніть кнопку під сповіщенням.`);
  } catch (e) {
    console.error(e);
  }
  return json({ ok: true });
});
