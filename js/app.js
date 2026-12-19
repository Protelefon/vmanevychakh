// Спільний код для всіх сторінок: підключення, вхід, шапка, утиліти.
import { createClient } from './vendor/supabase.js'; // локальна копія: швидше, без чужих серверів
import { SUPABASE_URL, SUPABASE_ANON_KEY, SITE_NAME, TELEGRAM_BOT } from './config.js';
import { CITY } from './cities.js';
export { CITY };

export const configured = !SUPABASE_URL.includes('ВАШ-ПРОЄКТ') && !SUPABASE_ANON_KEY.includes('ВСТАВ');
export const sb = createClient(
  configured ? SUPABASE_URL : 'https://example.supabase.co',
  configured ? SUPABASE_ANON_KEY : 'public-anon-key'
);

// ---------- Утиліти ----------

export const $ = (sel, root = document) => root.querySelector(sel);
export const param = (name) => new URLSearchParams(location.search).get(name);

export function esc(s) {
  return String(s ?? '').replace(/[&<>"']/g, (c) => ({
    '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;',
  }[c]));
}

export function formatPrice(l) {
  if (l.price === null || l.price === undefined) return 'Ціна договірна';
  if (Number(l.price) === 0) return 'Безкоштовно';
  return Number(l.price).toLocaleString('uk-UA') + ' грн';
}

export function timeAgo(date) {
  const d = new Date(date);
  const s = (Date.now() - d.getTime()) / 1000;
  if (s < 60) return 'щойно';
  if (s < 3600) return `${Math.floor(s / 60)} хв тому`;
  const today = new Date(); today.setHours(0, 0, 0, 0);
  const time = d.toLocaleTimeString('uk-UA', { hour: '2-digit', minute: '2-digit' });
  if (d >= today) return `сьогодні о ${time}`;
  if (d >= new Date(today.getTime() - 86400000)) return `вчора о ${time}`;
  return d.toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' });
}

export function photoUrl(path) {
  if (!path) return '/icons/placeholder.svg';
  if (/^https:\/\//.test(path)) return path; // фото товарів магазинів (із сайту магазину)
  return sb.storage.from('listing-photos').getPublicUrl(path).data.publicUrl;
}

export function toast(text, type = 'ok') {
  const el = document.createElement('div');
  el.className = `fixed left-1/2 -translate-x-1/2 bottom-24 md:bottom-8 z-50 px-4 py-3 rounded-xl shadow-lg text-white text-sm ${type === 'error' ? 'bg-red-600' : 'bg-gray-900'}`;
  el.textContent = text;
  document.body.appendChild(el);
  setTimeout(() => el.remove(), 3500);
}

export function listingCard(l) {
  return `
  <a href="/listing.html?id=${l.id}" class="block bg-white rounded-2xl overflow-hidden shadow-sm hover:shadow-md transition">
    <div class="aspect-[4/3] bg-white">
      <img src="${esc(photoUrl(l.photos?.[0]))}" alt="" loading="lazy" class="w-full h-full object-contain bg-white" onerror="this.onerror=null;this.src='/icons/placeholder.svg'">
    </div>
    <div class="p-3">
      <div class="font-semibold text-gray-900 line-clamp-2 leading-snug">${esc(l.title)}</div>
      <div class="mt-1 text-lg font-bold text-emerald-700">${esc(formatPrice(l))}</div>
      ${l.shop_id && l.online_price ? `<div class="text-xs text-gray-500">🛒 на сайті магазину <b class="text-emerald-700">${esc(formatPrice({ price: l.online_price }))}</b></div>` : ''}
      <div class="mt-1 text-xs text-gray-500">${l.shop_id ? '🏪 Магазин' : esc(timeAgo(l.created_at))} · ${esc(l.locality)}</div>
      ${l.status === 'sold' ? '<div class="mt-1 text-xs font-semibold text-orange-600">Продано</div>' : ''}
      ${l.status === 'expired' ? '<div class="mt-1 text-xs font-semibold text-gray-500">Термін показу завершився</div>' : ''}
    </div>
  </a>`;
}

// ---------- Статистика для магазинів (перегляди, дзвінки, час на сторінці) ----------

function visitorId() {
  try {
    let v = localStorage.getItem('vm_vid');
    if (!v) { v = (crypto.randomUUID?.() || String(Math.random()).slice(2) + Date.now()).replace(/-/g, '').slice(0, 32); localStorage.setItem('vm_vid', v); }
    return v;
  } catch { return null; }
}

// kind: view | phone | site | shop_view | time
export function track(kind, { listingId = null, shopId = null, seconds = null, beacon = false } = {}) {
  const session = visitorId();
  if (!session || !configured) return;
  const body = { p_kind: kind, p_listing_id: listingId, p_shop_id: shopId, p_seconds: seconds, p_session: session };
  if (beacon) {
    // при закритті сторінки звичайний запит може не встигнути
    fetch(`${SUPABASE_URL}/rest/v1/rpc/track_event`, {
      method: 'POST', keepalive: true,
      headers: { apikey: SUPABASE_ANON_KEY, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    }).catch(() => {});
    return;
  }
  sb.rpc('track_event', body).then(() => {}, () => {});
}

// Скільки часу людина реально дивилась сторінку (лише поки вкладка відкрита)
export function trackTimeOnPage(opts) {
  let visibleSince = document.visibilityState === 'visible' ? Date.now() : null;
  let total = 0;
  const flush = () => {
    if (visibleSince) { total += Date.now() - visibleSince; visibleSince = null; }
    const sec = Math.round(total / 1000);
    if (sec >= 2) { track('time', { ...opts, seconds: Math.min(sec, 1800), beacon: true }); total = 0; }
  };
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') flush(); else visibleSince = Date.now();
  });
  addEventListener('pagehide', flush);
}

// ---------- Ліміти й термін показу ----------

export const LISTING_DAYS = 60;

export function formatDate(d) {
  return new Date(d).toLocaleDateString('uk-UA', { day: 'numeric', month: 'long' });
}

export function daysLeft(l) {
  return Math.ceil((new Date(l.expires_at) - Date.now()) / 86400000);
}

// Зрозумілий текст замість технічної помилки бази
export function listingErrorText(err) {
  const m = String(err?.message || err || '');
  const lim = m.match(/LIMIT_ACTIVE:(\d+)/);
  if (lim) return `У вас уже ${lim[1]} активних оголошень — це максимум. Позначте продане «Продано» або приховайте непотрібне.`;
  if (m.includes('DUPLICATE_LISTING')) return 'У вас уже є оголошення з такою назвою. Відредагуйте його замість нового.';
  if (m.includes('listings_photos_max')) return 'Забагато фото: можна до 8.';
  if (m.includes('BAD_PHOTO_PATH')) return 'Не вдалося прикріпити фото. Оновіть сторінку і спробуйте ще раз.';
  if (m.includes('NOT_RENEWABLE')) return 'Це оголошення не можна продовжити.';
  return 'Помилка: ' + (m || 'не вдалося зберегти');
}

// ---------- Сповіщення на сайті: звук і лічильник у вкладці ----------

let _audio;
export function beep() {
  try {
    _audio ||= new (window.AudioContext || window.webkitAudioContext)();
    const t = _audio.currentTime;
    [880, 1320].forEach((f, i) => {
      const o = _audio.createOscillator(); const g = _audio.createGain();
      o.frequency.value = f; o.connect(g); g.connect(_audio.destination);
      g.gain.setValueAtTime(0.0001, t + i * 0.15);
      g.gain.exponentialRampToValueAtTime(0.15, t + i * 0.15 + 0.02);
      g.gain.exponentialRampToValueAtTime(0.0001, t + i * 0.15 + 0.14);
      o.start(t + i * 0.15); o.stop(t + i * 0.15 + 0.15);
    });
  } catch { /* браузер не дозволив звук — нічого страшного */ }
}

let _baseTitle;
function setTitleCount(n) {
  _baseTitle ??= document.title.replace(/^\(\d+\+?\)\s*/, '');
  document.title = n ? `(${n > 99 ? '99+' : n}) ${_baseTitle}` : _baseTitle;
}

// ---------- Вхід / користувач ----------

let _profile;
export async function getUser() {
  if (!configured) return null;
  const { data } = await sb.auth.getSession();
  return data.session?.user ?? null;
}

export async function getProfile() {
  if (_profile !== undefined) return _profile;
  const user = await getUser();
  if (!user) return (_profile = null);
  const { data } = await sb.from('profiles').select(PROFILE_COLS).eq('id', user.id).single();
  return (_profile = data);
}

const PROFILE_COLS = 'id,name,avatar_url,locality,is_admin,is_banned,created_at,phone_verified_at,show_phone';

// ---------- Підтвердження номера через Telegram ----------

export function formatPhone(p) {
  const d = String(p || '').replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('380')) return `+380 ${d.slice(3, 5)} ${d.slice(5, 8)} ${d.slice(8, 10)} ${d.slice(10)}`;
  return d ? '+' + d : '';
}

// Малює блок «Підтвердіть номер» у el; коли бот підтвердить номер — викликає onDone()
export async function renderPhoneVerify(el, onDone, purpose = 'post') {
  const why = purpose === 'chat'
    ? 'Щоб писати продавцям, один раз підтвердіть номер через Telegram. Тоді відповідь продавця одразу прийде вам у Telegram, навіть коли сайт закритий.'
    : 'Щоб подавати оголошення й отримувати в Telegram сповіщення про нові повідомлення, один раз підтвердіть свій номер.';
  el.innerHTML = `
    <div class="bg-white rounded-2xl shadow-sm p-5 border-2 border-sky-200">
      <div class="flex items-start gap-3">
        <div class="text-3xl leading-none">📱</div>
        <div>
          <h2 class="font-bold text-lg">Підтвердіть номер телефону</h2>
          <p class="text-gray-600 text-sm mt-1">${why} Відкриється наш бот — натисніть у ньому «Поділитися номером». Це займе 10 секунд.</p>
        </div>
      </div>
      <a data-tg-link target="_blank" rel="noopener" class="mt-4 flex items-center justify-center gap-2 w-full px-3 text-center bg-sky-500 hover:bg-sky-600 text-white font-semibold py-3 rounded-xl opacity-60 pointer-events-none">
        <svg aria-hidden="true" width="20" height="20" viewBox="0 0 24 24" fill="currentColor"><path d="M21.4 4.2 2.9 11.3c-1.3.5-1.2 1.2-.2 1.5l4.7 1.5 1.8 5.6c.2.6.4.8.9.8.4 0 .6-.2.9-.5l2.3-2.2 4.7 3.5c.9.5 1.5.2 1.7-.8l3.1-14.6c.3-1.3-.5-1.9-1.4-1.5zM8.9 14l9-5.7c.4-.3.8-.1.5.2l-7.6 6.9-.3 3.2L8.9 14z"/></svg>
        Підтвердити через Telegram
      </a>
      <p data-tg-status class="text-xs text-gray-500 mt-2 text-center">Номер бачитимуть покупці лише після натискання «Показати телефон».</p>
    </div>`;
  const link = el.querySelector('[data-tg-link]');
  const status = el.querySelector('[data-tg-status]');
  const { data: token, error } = await sb.rpc('start_phone_verification');
  if (error || !token) {
    status.textContent = 'Не вдалося підготувати посилання. Оновіть сторінку.';
    return;
  }
  link.href = `https://t.me/${TELEGRAM_BOT}?start=${token}`;
  link.classList.remove('opacity-60', 'pointer-events-none');
  link.addEventListener('click', () => {
    status.textContent = 'Чекаю підтвердження з Telegram… Після «Поділитися номером» поверніться сюди.';
  });
  const user = await getUser();
  const started = Date.now();
  const timer = setInterval(async () => {
    if (Date.now() - started > 30 * 60 * 1000) return clearInterval(timer);
    if (document.visibilityState !== 'visible') return;
    const { data } = await sb.from('profiles').select('phone_verified_at').eq('id', user.id).single();
    if (data?.phone_verified_at) {
      clearInterval(timer);
      _profile = undefined;
      toast('Номер підтверджено ✅');
      onDone?.();
    }
  }, 3000);
}

export async function signIn() {
  if (!configured) return toast('Спершу налаштуй Supabase у js/config.js', 'error');
  await sb.auth.signInWithOAuth({
    provider: 'google',
    options: { redirectTo: location.href },
  });
}

export async function signOut() {
  await sb.auth.signOut();
  location.href = '/';
}

// Для сторінок, де потрібен вхід
export async function requireUser() {
  const user = await getUser();
  if (!user) {
    $('main').innerHTML = `
      <div class="max-w-md mx-auto text-center bg-white rounded-2xl p-8 shadow-sm mt-8">
        <div class="text-4xl">👋</div>
        <h1 class="text-xl font-bold mt-3">Увійди, щоб продовжити</h1>
        <p class="text-gray-600 mt-2">Вхід потрібен, щоб подавати оголошення і писати продавцям.</p>
        <button id="loginBig" class="mt-5 w-full bg-emerald-600 hover:bg-emerald-700 text-white font-semibold py-3 rounded-xl">Увійти через Google</button>
      </div>`;
    $('#loginBig').onclick = signIn;
    throw new Error('not-signed-in');
  }
  return user;
}

// ---------- Шапка і нижнє меню ----------

export async function initLayout(active = '') {
  document.title = document.title ? `${document.title} — ${SITE_NAME}` : SITE_NAME;
  const user = await getUser();
  const profile = user ? await getProfile() : null;

  const header = document.createElement('header');
  header.className = 'bg-white border-b sticky top-0 z-40';
  header.innerHTML = `
    <div class="max-w-6xl mx-auto px-4 h-14 flex items-center gap-3">
      <a href="/" class="font-extrabold text-xl text-emerald-700 whitespace-nowrap">${esc(CITY.prefix)}<span class="text-gray-900">${esc(CITY.name)}</span></a>
      <div class="flex-1"></div>
      <a href="/chats.html" class="hidden md:flex relative items-center gap-1 px-3 py-2 rounded-lg hover:bg-gray-100 ${active === 'chats' ? 'text-emerald-700' : 'text-gray-700'}">
        💬 Чати <span data-unread class="hidden absolute -top-0.5 right-0 bg-red-600 text-white text-[10px] font-bold rounded-full min-w-[18px] h-[18px] px-1 grid place-items-center"></span>
      </a>
      <a href="/my.html" class="hidden md:block px-3 py-2 rounded-lg hover:bg-gray-100 ${active === 'my' ? 'text-emerald-700' : 'text-gray-700'}">Мої оголошення</a>
      ${profile?.is_admin ? '<a href="/admin.html" class="hidden md:block px-3 py-2 rounded-lg hover:bg-gray-100 text-gray-700">Адмінка</a>' : ''}
      <a href="/new.html" class="hidden md:block bg-emerald-600 hover:bg-emerald-700 text-white font-semibold px-4 py-2 rounded-xl">+ Подати оголошення</a>
      ${user
        ? `<button id="userBtn" title="Вийти" class="w-9 h-9 rounded-full overflow-hidden bg-gray-200 shrink-0">
             ${profile?.avatar_url ? `<img src="${esc(profile.avatar_url)}" class="w-full h-full object-cover" referrerpolicy="no-referrer">` : '👤'}
           </button>`
        : '<button id="loginBtn" class="px-3 py-2 rounded-lg border font-medium hover:bg-gray-50 whitespace-nowrap">Увійти</button>'}
    </div>
    ${configured ? '' : '<div class="bg-amber-100 text-amber-900 text-sm text-center py-2 px-4">Сайт ще не підключено до бази. Відкрий <b>js/config.js</b> і встав ключі Supabase (див. README.md).</div>'}`;
  document.body.prepend(header);

  const nav = document.createElement('nav');
  nav.className = 'md:hidden fixed bottom-0 inset-x-0 bg-white border-t z-40 grid grid-cols-4 text-xs pb-[env(safe-area-inset-bottom)]';
  const item = (href, icon, label, key) =>
    `<a href="${href}" class="relative flex flex-col items-center py-2 ${active === key ? 'text-emerald-700 font-semibold' : 'text-gray-600'}"><span class="text-xl">${icon}</span>${label}${key === 'chats' ? '<span data-unread class="hidden absolute top-1 right-[28%] bg-red-600 text-white text-[10px] font-bold rounded-full min-w-[18px] h-[18px] px-1 grid place-items-center"></span>' : ''}</a>`;
  nav.innerHTML =
    item('/', '🏠', 'Головна', 'home') +
    item('/new.html', '➕', 'Подати', 'new') +
    item('/chats.html', '💬', 'Чати', 'chats') +
    item('/my.html', '👤', 'Моє', 'my');
  document.body.appendChild(nav);

  const footer = document.createElement('footer');
  footer.className = 'max-w-6xl mx-auto px-4 py-6 text-center text-xs text-gray-500';
  footer.innerHTML = `© ${new Date().getFullYear()} ${SITE_NAME} · <a href="/business.html" class="underline hover:text-gray-800">Для бізнесу</a> · <a href="/privacy.html" class="underline hover:text-gray-800">Політика конфіденційності</a>`;
  document.querySelector('main')?.after(footer);

  $('#loginBtn')?.addEventListener('click', signIn);
  $('#userBtn')?.addEventListener('click', () => { if (confirm('Вийти з акаунта?')) signOut(); });

  if (user) {
    refreshUnread();
    // На всіх сторінках, крім чатів (там своя логіка): нове повідомлення → звук і лічильник
    if (location.pathname !== '/chats.html') {
      sb.channel('unread-watch')
        .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'messages' }, (p) => {
          if (p.new.sender_id === user.id) return;
          beep();
          refreshUnread();
          toast('💬 Нове повідомлення — відкрийте «Чати»');
        })
        .subscribe();
    }
  }
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  hideBoot();
  return { user, profile };
}

// Екран завантаження (#boot у кожній сторінці) ховаємо, щойно сторінка готова
export function hideBoot() {
  const b = document.getElementById('boot');
  if (!b) return;
  b.classList.add('hide');
  setTimeout(() => b.remove(), 300);
}

export async function refreshUnread() {
  const { data } = await sb.rpc('unread_count');
  document.querySelectorAll('[data-unread]').forEach((el) => {
    el.textContent = data > 99 ? '99+' : data;
    el.classList.toggle('hidden', !data);
  });
  setTitleCount(data || 0);
}

// ---------- Довідники ----------

let _cats, _locs;
export async function getCategories() {
  if (_cats) return _cats;
  const { data } = await sb.from('categories').select('*').order('sort');
  return (_cats = data || []);
}
export async function getLocalities() {
  if (_locs) return _locs;
  const { data } = await sb.from('localities').select('*').eq('city_id', CITY.id).order('sort').order('name');
  return (_locs = data || []);
}

// ---------- Стиснення фото перед завантаженням ----------

export async function compressImage(file, maxSide = 1600, quality = 0.82) {
  const bitmap = await createImageBitmap(file, { imageOrientation: 'from-image' });
  const scale = Math.min(1, maxSide / Math.max(bitmap.width, bitmap.height));
  const canvas = document.createElement('canvas');
  canvas.width = Math.round(bitmap.width * scale);
  canvas.height = Math.round(bitmap.height * scale);
  canvas.getContext('2d').drawImage(bitmap, 0, 0, canvas.width, canvas.height);
  return new Promise((res) => canvas.toBlob(res, 'image/jpeg', quality));
}
