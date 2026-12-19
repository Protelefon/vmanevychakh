-- =====================================================================
--  ВМаневичах — магазини та автоматичне наповнення товарами
--  Запускається після 005. Можна запускати повторно.
--
--  • таблиця shops: картка магазину (назва, адреса, телефон, години)
--  • оголошення магазину мають shop_id + external_id (код товару в магазині)
--  • сервер (функція shop-sync) кожні 15 хв оновлює товари: нові — додає,
--    змінені — оновлює, яких більше немає в наявності — приховує
--  • користувач не може сам «приписати» оголошення до чужого магазину
--  • нова категорія «Аксесуари»
-- =====================================================================

insert into public.categories (slug, name, icon, sort)
values ('accessories', 'Аксесуари', '🎧', 15)
on conflict (slug) do nothing;

create table if not exists public.shops (
  id               int generated always as identity primary key,
  owner_id         uuid not null references public.profiles(id) on delete cascade,
  slug             text not null unique,
  name             text not null,
  locality         text not null default 'Маневичі',
  address          text,
  phone            text,
  hours            text,
  website          text,
  logo_url         text,
  feed_type        text not null default 'protelefon',
  feed_url         text,
  is_active        boolean not null default true,
  last_sync_at     timestamptz,
  last_sync_result jsonb,
  created_at       timestamptz not null default now()
);
alter table public.shops enable row level security;
drop policy if exists "shops read" on public.shops;
create policy "shops read" on public.shops for select using (true);
revoke all on public.shops from anon, authenticated;
grant select (id, owner_id, slug, name, locality, address, phone, hours, website, logo_url, is_active, last_sync_at)
  on public.shops to anon, authenticated;

alter table public.listings add column if not exists shop_id     int references public.shops(id) on delete cascade;
alter table public.listings add column if not exists external_id text;
alter table public.listings add column if not exists stock       int;

create unique index if not exists listings_shop_ext_uq on public.listings (shop_id, external_id);
create index if not exists listings_shop_feed_idx on public.listings (shop_id, status, created_at desc);

-- ---------- Захист: оновлений listings_guard ----------
-- Відмінності від 003:
--  • клієнт не може ставити/міняти shop_id, external_id, stock
--  • фото-посилання https:// дозволені лише в оголошеннях магазину
--  • сервер (синхронізація) не підпадає під ліміт і перевірку дублікатів
create or replace function public.listings_guard()
returns trigger language plpgsql set search_path = public as $$
declare
  is_client  boolean := current_user in ('anon','authenticated');
  privileged boolean := public.is_admin();
  lim        int;
  cnt        int;
  p          text;
begin
  if is_client then
    if tg_op = 'INSERT' then
      new.shop_id := null; new.external_id := null; new.stock := null;
    else
      new.shop_id := old.shop_id; new.external_id := old.external_id; new.stock := old.stock;
    end if;
  end if;

  if tg_op = 'INSERT' then
    if is_client or new.expires_at is null then
      new.expires_at := now() + interval '60 days';
    end if;
    if is_client then new.expiry_notified_at := null; end if;
  elsif is_client then
    new.expires_at         := old.expires_at;
    new.expiry_notified_at := old.expiry_notified_at;
    if old.status = 'expired' and new.status = 'active' then
      new.status := 'expired';
    end if;
  end if;

  if tg_op = 'UPDATE' and new.status = 'active' and old.status <> 'active' and new.expires_at < now() then
    new.expires_at := now() + interval '60 days';
    new.expiry_notified_at := null;
  end if;

  if is_client and not privileged then
    foreach p in array coalesce(new.photos, '{}') loop
      if new.shop_id is not null and p like 'https://%' then
        continue;
      end if;
      if split_part(p, '/', 1) <> new.user_id::text then
        raise exception 'BAD_PHOTO_PATH' using hint = 'Фото має бути завантажене з вашого акаунта';
      end if;
    end loop;
  end if;

  if privileged or not is_client or new.status <> 'active' or new.shop_id is not null then
    return new;
  end if;

  if tg_op = 'INSERT' or old.status <> 'active' then
    lim := public.listing_limit_for(new.user_id);
    select count(*) into cnt from public.listings
      where user_id = new.user_id and status = 'active' and shop_id is null and id <> coalesce(new.id, -1);
    if cnt >= lim then
      raise exception 'LIMIT_ACTIVE:%', lim
        using hint = 'Досягнуто ліміт активних оголошень';
    end if;
  end if;

  if tg_op = 'INSERT' or old.status <> 'active' or public.norm_title(old.title) <> public.norm_title(new.title) then
    if exists (
      select 1 from public.listings
      where user_id = new.user_id and status in ('active','hidden') and shop_id is null
        and id <> coalesce(new.id, -1)
        and public.norm_title(title) = public.norm_title(new.title)
    ) then
      raise exception 'DUPLICATE_LISTING' using hint = 'У вас уже є оголошення з такою назвою';
    end if;
  end if;

  return new;
end $$;

-- Ліміт у «Моє» рахує лише власні (не магазинні) оголошення
create or replace function public.my_settings()
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'telegram_connected', p.telegram_id is not null,
    'notify_telegram',    p.notify_telegram,
    'max_active',         coalesce(p.max_active_listings, 30),
    'active_count',       (select count(*) from public.listings l
                           where l.user_id = p.id and l.status = 'active' and l.shop_id is null)
  )
  from public.profiles p where p.id = auth.uid()
$$;

-- ---------- Перший магазин: Pro’телефон ----------
insert into public.shops (owner_id, slug, name, address, phone, hours, website, logo_url, feed_type, feed_url)
select p.id, 'protelefon', 'Pro’телефон', 'Маневичі, вул. Незалежності, 34/3', '+380967411713',
       'Щодня, крім суботи, 9:00–19:00', 'https://protelefon.ua', null, 'protelefon',
       'https://protelefon.ua/.netlify/functions/catalog-products?availability=available&site_catalog=1&sort=recommended'
from auth.users u join public.profiles p on p.id = u.id
where u.email = 'serjiksv87@gmail.com'
on conflict (slug) do nothing;

-- ---------- Розклад синхронізації (кожні 15 хв) ----------
insert into public.app_internal (key, value) values
  ('shop_sync_url', 'https://tddwhtughqqfzjduymgi.supabase.co/functions/v1/shop-sync')
on conflict (key) do nothing;

create or replace function public.run_shop_sync()
returns void language plpgsql security definer set search_path = public as $$
declare u text; s text;
begin
  select value into u from public.app_internal where key = 'shop_sync_url';
  select value into s from public.app_internal where key = 'notify_secret';
  perform net.http_post(
    url     := u,
    body    := '{}'::jsonb,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-vm-internal', s),
    timeout_milliseconds := 120000
  );
end $$;
revoke execute on function public.run_shop_sync() from public, anon, authenticated;

do $$
begin
  perform cron.unschedule('vm-shop-sync');
exception when others then null;
end $$;
select cron.schedule('vm-shop-sync', '*/15 * * * *', 'select public.run_shop_sync()');

select id, slug, name, owner_id from public.shops;
