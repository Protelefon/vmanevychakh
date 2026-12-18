// Спільний код для всіх сторінок: підключення, вхід, шапка, утиліти.
import { createClient } from 'https://cdn.jsdelivr.net/npm/@supabase/supabase-js@2/+esm';
import { SUPABASE_URL, SUPABASE_ANON_KEY, SITE_NAME } from './config.js';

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
    <div class="aspect-[4/3] bg-gray-100">
      <img src="${esc(photoUrl(l.photos?.[0]))}" alt="" loading="lazy" class="w-full h-full object-cover">
    </div>
    <div class="p-3">
      <div class="font-semibold text-gray-900 line-clamp-2 leading-snug">${esc(l.title)}</div>
      <div class="mt-1 text-lg font-bold text-emerald-700">${esc(formatPrice(l))}</div>
      <div class="mt-1 text-xs text-gray-500">${esc(l.locality)} · ${esc(timeAgo(l.created_at))}</div>
      ${l.status === 'sold' ? '<div class="mt-1 text-xs font-semibold text-orange-600">Продано</div>' : ''}
    </div>
  </a>`;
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
  const { data } = await sb.from('profiles').select('*').eq('id', user.id).single();
  return (_profile = data);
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
      <a href="/" class="font-extrabold text-xl text-emerald-700 whitespace-nowrap">В<span class="text-gray-900">Маневичах</span></a>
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
  footer.innerHTML = `© ${new Date().getFullYear()} ${SITE_NAME} · <a href="/privacy.html" class="underline hover:text-gray-800">Політика конфіденційності</a>`;
  document.querySelector('main')?.after(footer);

  $('#loginBtn')?.addEventListener('click', signIn);
  $('#userBtn')?.addEventListener('click', () => { if (confirm('Вийти з акаунта?')) signOut(); });

  if (user) refreshUnread();
  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {});
  return { user, profile };
}

export async function refreshUnread() {
  const { data } = await sb.rpc('unread_count');
  document.querySelectorAll('[data-unread]').forEach((el) => {
    el.textContent = data > 99 ? '99+' : data;
    el.classList.toggle('hidden', !data);
  });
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
  const { data } = await sb.from('localities').select('*').order('sort').order('name');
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
