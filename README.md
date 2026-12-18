# ВМаневичах — оголошення Маневич і району

Перша версія (MVP): приватні оголошення з фото, пошук і фільтри, вхід через Google, чат «покупець ↔ продавець», скарги та адмінка. Сайт можна встановити на телефон як застосунок (PWA).

## Що де лежить

| Файл | Що робить |
|---|---|
| `index.html` | Головна: пошук, категорії, фільтри, стрічка оголошень |
| `listing.html` | Сторінка оголошення: фото, опис, «Написати продавцю», телефон, скарга |
| `new.html` | Подати / редагувати оголошення (фото стискаються перед завантаженням) |
| `my.html` | Мій профіль і мої оголошення (активні / продані / приховані) |
| `chats.html` | Чати в реальному часі |
| `admin.html` | Адмінка: статистика, скарги, блокування, бан |
| `js/config.js` | **Сюди вставляються ключі Supabase** |
| `js/app.js` | Спільний код: вхід, шапка, нижнє меню, утиліти |
| `supabase/schema.sql` | Уся база: таблиці, правила доступу, сховище фото |
| `manifest.webmanifest`, `sw.js`, `icons/` | Встановлення на телефон |

---

## Запуск за 6 кроків

### 1. Створи проєкт у Supabase
1. Зайди на https://supabase.com → **New project**.
2. Назва: `vmanevychakh`, регіон: **Central EU (Frankfurt)** — найближчий до України.
3. Запиши пароль бази кудись надійно.

### 2. Створи базу
1. У проєкті: **SQL Editor → New query**.
2. Відкрий файл `supabase/schema.sql`, скопіюй усе, встав і натисни **Run**.
3. Має бути «Success». Файл можна запускати повторно — нічого не задублюється.

### 3. Увімкни вхід через Google
1. https://console.cloud.google.com → створи проєкт → **APIs & Services → OAuth consent screen** (тип External, назва «ВМаневичах», твоя пошта).
2. **Credentials → Create credentials → OAuth client ID → Web application**.
3. У **Authorized redirect URIs** додай:
   `https://ВАШ-ПРОЄКТ.supabase.co/auth/v1/callback`
   (точну адресу видно в Supabase: Authentication → Sign In / Providers → Google).
4. Скопіюй **Client ID** і **Client Secret** у Supabase → Authentication → Sign In / Providers → **Google** → Enable → Save.

### 4. Встав ключі в сайт
Supabase → **Project Settings → API**. Скопіюй:
- **Project URL** → у `js/config.js` замість `https://ВАШ-ПРОЄКТ.supabase.co`
- **anon public** ключ → замість `ВСТАВ_СЮДИ_ANON_KEY`

> Ключ `anon` безпечно тримати на сайті: доступ до даних захищають правила в базі. Ключ `service_role` — **ніколи** не вставляй у сайт.

### 5. Перевір на комп'ютері
Сайт треба відкривати через локальний сервер (подвійний клік по `index.html` не спрацює).
1. У VS Code встанови розширення **Live Server**.
2. Відкрий папку `ВМаневичах` → правий клік по `index.html` → **Open with Live Server**.
3. У Supabase → **Authentication → URL Configuration → Redirect URLs** додай `http://127.0.0.1:5500/**`, інакше після входу через Google не повернеться назад.

### 6. Опублікуй на Netlify
1. https://app.netlify.com → **Add new site → Deploy manually** → перетягни папку `ВМаневичах`.
2. Отримаєш адресу на кшталт `https://vmanevychakh.netlify.app`.
3. У Supabase → **Authentication → URL Configuration**:
   - **Site URL**: адреса з Netlify
   - **Redirect URLs**: додай `https://vmanevychakh.netlify.app/**`
4. Коли купиш домен — підключиш його в Netlify (Domain management) і так само додаси в Redirect URLs.

### Зроби себе адміном
Зайди на сайт через Google один раз, потім у Supabase → SQL Editor:
```sql
update public.profiles set is_admin = true
where id = (select id from auth.users where email = 'твоя_пошта@gmail.com');
```
Після цього в шапці з'явиться «Адмінка», а на чужих оголошеннях — кнопка «Заблокувати».

---

## Як змінювати категорії й населені пункти
Supabase → **Table Editor** → таблиці `categories` і `localities`. Поле `sort` — порядок (менше число = вище). Стартовий список сіл короткий, допиши всі села громади.

## Що вже захищено
- Редагувати/видаляти оголошення може лише автор або адмін.
- Заблоковане модератором оголошення автор сам не розблокує.
- Зробити себе адміном чи зняти бан через сайт неможливо.
- Чати бачать лише двоє учасників.
- Фото кожен завантажує тільки у свою папку, до 5 МБ, лише зображення.
- Забанений користувач не може подавати оголошення, писати в чат і вантажити фото.

## Наступні етапи
1. **Етап 2:** профілі бізнесів + імпорт товарів з їхньої бази (Excel/CSV/API).
2. **Етап 3:** платні міні-магазини, платне підняття оголошень (оплата через LiqPay або Monobank).
3. **Етап 4:** застосунки в Google Play / App Store, нові міста.
