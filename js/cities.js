// 🏙 Міста платформи. Кожне місто має свою назву-заголовок («УМаневичах», «УКовелі»…),
// свої населені пункти, оголошення й магазини. Усі міста — один сайт і одна база.
// Місто визначається за доменом; для перевірки можна відкрити сайт з ?city=slug.
//
// Щоб додати місто: 1) рядок у таблиці public.cities (Supabase); 2) запис тут з тим самим id;
// 3) населені пункти з цим city_id; 4) домен у Netlify.

export const CITIES = [
  {
    id: 1,
    slug: 'manevychi',
    prefix: 'У',               // перша літера в логотипі (зелена)
    name: 'Маневичах',         // решта логотипу: «УМаневичах»
    where: 'у Маневичах та районі',
    domains: ['vmanevichah.com', 'www.vmanevichah.com', 'vmanevychakh.netlify.app'],
  },
];

const DEFAULT_SLUG = 'manevychi';

function detect() {
  const bySlug = (s) => CITIES.find((c) => c.slug === s);
  try {
    const q = new URLSearchParams(location.search).get('city');
    if (q && bySlug(q)) { localStorage.setItem('vm_city', q); return bySlug(q); }
  } catch { /* приватний режим */ }
  const byHost = CITIES.find((c) => c.domains.includes(location.hostname));
  if (byHost) return byHost;
  try { const saved = bySlug(localStorage.getItem('vm_city')); if (saved) return saved; } catch { /* */ }
  return bySlug(DEFAULT_SLUG);
}

export const CITY = detect();
export const SITE_TITLE = CITY.prefix + CITY.name; // «УМаневичах»
