// ⚙️ Налаштування підключення до Supabase (проєкт vmanevychakh, організація VManevychakh).
// Цей ключ публічний ("publishable") — його можна тримати на сайті,
// доступ до даних захищають правила в supabase/schema.sql.

export const SUPABASE_URL = 'https://tddwhtughqqfzjduymgi.supabase.co';
export const SUPABASE_ANON_KEY = 'sb_publishable_MsOsg_xNJbTNg7sctQwdzQ_HUtIsbY7';

// Назва сайту залежить від міста — див. js/cities.js
export { SITE_TITLE as SITE_NAME } from './cities.js';
export const TELEGRAM_BOT = 'VManevichahBot'; // username бота без @
export const MAX_PHOTOS = 8;
export const PAGE_SIZE = 24;
