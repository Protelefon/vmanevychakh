// УМаневичах — синхронізація товарів магазинів.
// Викликається з бази кожні 15 хв (pg_cron → run_shop_sync) із секретом x-vm-internal.
// Для кожного активного магазину: забирає каталог товарів у наявності, додає нові,
// оновлює змінені, приховує ті, яких більше немає.
// Ручна перевірка: GET ?health=1 (без секрету — лише статус останньої синхронізації).
import { createClient } from "npm:@supabase/supabase-js@2";

const sb = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, {
  auth: { persistSession: false },
});

const KEEP_DAYS = 3; // якщо синхронізація зупиниться, товари самі зникнуть через 3 дні
const DETAILS_PER_RUN = 400;       // скільки карток товару (усі фото + опис) забираємо за один прохід
const DETAILS_MAX_AGE_DAYS = 3;    // як часто оновлюємо фото й опис кожного товару
const MAX_PHOTOS = 8;

type Prod = {
  id: number; title: string; code?: string; category?: string; categoryId?: number;
  mainGroup?: { id: string }; brand?: string; price?: number; old_price?: number;
  residue?: number; image?: string; promo_text?: string;
  storePrice?: number; retailPrice?: number;
};

// ---------- Категорії ----------
function categorySlug(p: Prod): string {
  const g = p.mainGroup?.id;
  const c = (p.category || "").toLowerCase();
  if (g === "laptops") return "electronics";
  if (g === "phones") return /планшет/.test(c) ? "electronics" : "phones";
  if (/штатив/.test(c)) return "accessories";
  if (/дитяч/.test(c)) return "kids";
  if (/товари для дому|нічник|ламп|світло/.test(c)) return "home";
  if (/колонк|смартгодин|фітнес|відео|tv пристав|модем|роутер|комплектуюч|миш|клавіатур|комп аксес|аудіосервер|навушники|мікрофон|гарнітур/.test(c) && !/чохл/.test(c)) {
    return "electronics";
  }
  return "accessories";
}

// Підрозділ усередині категорії (кнопки-фільтри на сайті)
function subcategory(p: Prod, slug: string): string | null {
  const c = (p.category || "").toLowerCase();
  if (slug === "phones") return /кнопков/.test(c) ? "Кнопкові" : /iphone/.test(c) ? "iPhone" : "Android";
  if (slug === "electronics") {
    if (p.mainGroup?.id === "laptops") return "Ноутбуки";
    if (/планшет/.test(c)) return "Планшети";
    if (/навушник|гарнітур/.test(c)) return "Навушники";
    if (/колонк/.test(c)) return "Колонки";
    if (/смартгодин|фітнес/.test(c)) return "Смарт-годинники";
    if (/миш|клавіатур|комп|комплектуюч/.test(c)) return "Для комп’ютера";
    if (/модем|роутер|tv пристав/.test(c)) return "Інтернет і ТБ";
    if (/мікрофон/.test(c)) return "Мікрофони";
    if (/відео/.test(c)) return "Відеоспостереження";
    return "Інше";
  }
  if (slug === "accessories") {
    if (/чохл/.test(c)) return "Чохли";
    if (/скло|плівк/.test(c)) return "Захисне скло";
    if (/павербанк|power bank/.test(c)) return "Павербанки";
    if (/годинник/.test(c)) return "Для годинника";
    if (/ноутбук|мзп/.test(c)) return "Для ноутбука";
    if (/автотрим|fm модул|автоаксес|прикурювач/.test(c)) return "Для авто";
    if (/зарядн|блоки|бездротові зарядки/.test(c)) return "Зарядки";
    if (/шнур|адаптер|перехідник/.test(c)) return "Шнури й перехідники";
    if (/карти пам|флеш/.test(c)) return "Карти пам’яті";
    if (/батарейк|акумулятор|акамулятор/.test(c)) return "Батарейки";
    if (/штатив|кільцев/.test(c)) return "Штативи й лампи";
    return "Інше";
  }
  return null;
}

function condition(p: Prod): "new" | "used" {
  return /(^|[\s\/])б\s*[\/\\]?\s*в(\s|$)/.test((p.category || "").toLowerCase()) ? "used" : "new";
}

function describe(p: Prod, shop: any, shopText: string | null): string {
  const lines: string[] = [p.title];
  if (shopText) lines.push("", shopText);
  if (p.promo_text) lines.push("", `🔥 ${p.promo_text}`);
  lines.push("", `Стан: ${condition(p) === "used" ? "вживаний, перевірений магазином" : "новий"}`);
  if (p.brand) lines.push(`Бренд: ${p.brand}`);
  lines.push(`В наявності${p.residue && p.residue <= 3 ? `: ${p.residue} шт.` : ""}`);
  if (p.code) lines.push(`Код товару: ${p.code}`);
  lines.push("", `Магазин ${shop.name}`, `📍 ${shop.address}`, `🕘 ${shop.hours}`);
  return lines.join("\n").slice(0, 5000);
}

// ---------- Картка товару на сайті магазину: усі фото й опис ----------
const unhtml = (t: string) => t.replace(/<br\s*\/?>/gi, "\n").replace(/<[^>]+>/g, "")
  .replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&nbsp;/g, " ").replace(/&amp;/g, "&");

async function fetchDetails(shop: any, code: string): Promise<{ images: string[]; text: string | null } | null> {
  try {
    const base = String(shop.website || "").replace(/\/$/, "");
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), 8000);
    const r = await fetch(`${base}/product/${encodeURIComponent(code)}`, { signal: ctrl.signal, headers: { accept: "text/html" } });
    clearTimeout(t);
    if (!r.ok) return null;
    const html = await r.text();
    const images: string[] = [];
    for (const m of html.matchAll(/\/product-images\/[0-9a-f]{20,}\.(?:jpg|jpeg|png|webp)/gi)) {
      const u = base + m[0];
      if (!images.includes(u)) images.push(u);
    }
    const d = html.match(/<p[^>]*id="modal-description"[^>]*>([\s\S]*?)<\/p>/i);
    const text = d ? unhtml(d[1]).trim().slice(0, 3000) : null;
    return { images: images.slice(0, MAX_PHOTOS), text: text || null };
  } catch {
    return null;
  }
}

// ---------- Каталог protelefon (сторінки по 50) ----------
async function fetchProtelefon(feedUrl: string): Promise<Prod[]> {
  const get = async (page: number) => {
    for (let attempt = 0; attempt < 3; attempt++) {
      const r = await fetch(`${feedUrl}&page=${page}`, { headers: { "accept": "application/json" } });
      if (r.ok) {
        const j = await r.json();
        if (j.partial) throw new Error(`page ${page}: partial`);
        return j;
      }
      await new Promise((res) => setTimeout(res, 1000 * (attempt + 1)));
    }
    throw new Error(`page ${page}: failed`);
  };
  const first = await get(1);
  const pages = first.paging?.total_pages ?? 1;
  const total = first.paging?.total ?? 0;
  const out: Prod[] = [...first.products];
  const rest = Array.from({ length: pages - 1 }, (_, i) => i + 2);
  for (let i = 0; i < rest.length; i += 6) {
    const chunk = await Promise.all(rest.slice(i, i + 6).map(get));
    chunk.forEach((j) => out.push(...j.products));
  }
  const uniq = new Map<number, Prod>();
  out.forEach((p) => uniq.set(p.id, p));
  if (uniq.size < total * 0.95) throw new Error(`incomplete: ${uniq.size} of ${total}`);
  return [...uniq.values()];
}

async function syncShop(shop: any, cats: Record<string, number>) {
  const products = (await fetchProtelefon(shop.feed_url))
    .filter((p) => p.title && (p.residue ?? 1) > 0);

  // Наявні оголошення магазину
  const existing = new Map<string, any>();
  for (let from = 0; ; from += 1000) {
    const { data, error } = await sb.from("listings")
      .select("id, external_id, status, title, price, online_price, external_url, photos, category_id, subcategory, condition, description, stock, expires_at, shop_text, details_checked_at")
      .eq("shop_id", shop.id).range(from, from + 999);
    if (error) throw error;
    data.forEach((l) => existing.set(l.external_id, l));
    if (data.length < 1000) break;
  }
  const activeBefore = [...existing.values()].filter((l) => l.status === "active").length;
  if (activeBefore > 50 && products.length < activeBefore * 0.5) {
    throw new Error(`suspicious drop: ${products.length} vs ${activeBefore} active`);
  }

  const now = Date.now();

  // Які картки товару оновити в цей прохід: нові й давно не перевірені, спершу телефони та техніка
  const stale = (l: any) => !l?.details_checked_at || now - new Date(l.details_checked_at).getTime() > DETAILS_MAX_AGE_DAYS * 86400000;
  const prio = (p: Prod) => (p.mainGroup?.id === "accessories" ? 1 : 0);
  const want = products.filter((p) => p.code && existing.get(String(p.id))?.status !== "blocked" && stale(existing.get(String(p.id))))
    .sort((a, b) => prio(a) - prio(b)).slice(0, DETAILS_PER_RUN);
  const details = new Map<string, { images: string[]; text: string | null }>();
  for (let i = 0; i < want.length; i += 6) {
    const chunk = await Promise.all(want.slice(i, i + 6).map(async (p) => [String(p.id), await fetchDetails(shop, p.code!)] as const));
    for (const [id, d] of chunk) if (d) details.set(id, d);
  }

  const expires = new Date(now + KEEP_DAYS * 86400000).toISOString();
  const refreshBefore = now + (KEEP_DAYS - 1) * 86400000; // термін продовжуємо раз на добу
  const rows: any[] = [];
  let added = 0, changed = 0;
  for (const p of products) {
    const ext = String(p.id);
    const slug = categorySlug(p);
    // Основна ціна — магазинна; онлайн-ціна сайту — окремо, якщо вона нижча
    const online = p.price && p.price > 0 ? Math.round(p.price) : null;
    const storeRaw = p.retailPrice || p.storePrice;
    const store = storeRaw && storeRaw > 0 ? Math.round(storeRaw) : online;
    const prevRow = existing.get(ext);
    const det = details.get(ext);
    const keepOld = !det && prevRow?.details_checked_at && (prevRow.photos?.length ?? 0) > 0;
    const photos = det?.images.length ? det.images : keepOld ? prevRow.photos : (p.image ? [p.image] : []);
    const shopText: string | null = det ? det.text : (prevRow?.shop_text ?? null);
    const checkedAt: string | null = det ? new Date(now).toISOString() : (prevRow?.details_checked_at ?? null);
    const row = {
      user_id: shop.owner_id, shop_id: shop.id, external_id: ext,
      title: p.title.trim().slice(0, 100).padEnd(3, "."),
      description: describe(p, shop, shopText),
      shop_text: shopText,
      details_checked_at: checkedAt,
      price: store,
      online_price: online && store && online < store ? online : null,
      external_url: p.code && shop.website ? `${shop.website.replace(/\/$/, "")}/product/${encodeURIComponent(p.code)}` : null,
      is_negotiable: false,
      condition: condition(p),
      category_id: cats[slug] ?? cats["other"],
      subcategory: subcategory(p, slug),
      locality: shop.locality || "Маневичі",
      photos,
      stock: p.residue ?? null,
      status: "active",
      expires_at: expires,
      expiry_notified_at: new Date(now).toISOString(),
    };
    const old = existing.get(ext);
    if (old?.status === "blocked") continue; // модератор заблокував — не чіпаємо
    if (!old) { added++; rows.push(row); continue; }
    const same = old.status === "active" && old.title === row.title && Number(old.price ?? -1) === (row.price ?? -1) &&
      Number(old.online_price ?? -1) === (row.online_price ?? -1) && old.external_url === row.external_url &&
      old.category_id === row.category_id && old.subcategory === row.subcategory && old.condition === row.condition && old.description === row.description &&
      old.stock === row.stock && JSON.stringify(old.photos) === JSON.stringify(row.photos) &&
      old.details_checked_at === row.details_checked_at &&
      new Date(old.expires_at).getTime() > refreshBefore;
    if (!same) { changed++; rows.push(row); }
  }

  for (let i = 0; i < rows.length; i += 500) {
    const { error } = await sb.from("listings")
      .upsert(rows.slice(i, i + 500), { onConflict: "shop_id,external_id" });
    if (error) throw error;
  }

  // Немає в наявності — приховуємо
  const present = new Set(products.map((p) => String(p.id)));
  const gone = [...existing.values()].filter((l) => l.status === "active" && !present.has(l.external_id)).map((l) => l.id);
  for (let i = 0; i < gone.length; i += 200) {
    const { error } = await sb.from("listings").update({ status: "hidden" }).in("id", gone.slice(i, i + 200));
    if (error) throw error;
  }
  return { products: products.length, added, changed, hidden: gone.length, details: details.size,
    details_pending: products.filter((p) => !details.has(String(p.id)) && stale(existing.get(String(p.id)))).length };
}

Deno.serve(async (req) => {
  const url = new URL(req.url);
  if (req.method === "GET" && url.searchParams.has("health")) {
    const { data } = await sb.from("shops").select("slug, last_sync_at, last_sync_result");
    return Response.json({ ok: true, shops: data });
  }

  const internal = req.headers.get("x-vm-internal");
  const { data: s } = await sb.from("app_internal").select("value").eq("key", "notify_secret").maybeSingle();
  if (!internal || !s?.value || internal !== s.value) return new Response("forbidden", { status: 403 });

  const { data: catRows } = await sb.from("categories").select("id, slug");
  const cats = Object.fromEntries((catRows || []).map((c) => [c.slug, c.id]));
  const { data: shops } = await sb.from("shops").select("*").eq("is_active", true).not("feed_url", "is", null);

  const results: Record<string, unknown> = {};
  for (const shop of shops || []) {
    const started = Date.now();
    let result: any;
    try {
      result = { ok: true, ...(await syncShop(shop, cats)) };
    } catch (e) {
      result = { ok: false, error: String((e as Error)?.message || e) };
    }
    result.ms = Date.now() - started;
    results[shop.slug] = result;
    await sb.from("shops").update({
      last_sync_result: result,
      ...(result.ok ? { last_sync_at: new Date().toISOString() } : {}),
    }).eq("id", shop.id);
  }
  return Response.json(results);
});
