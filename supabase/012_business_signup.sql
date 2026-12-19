-- =====================================================================
--  УМаневичах — реєстрація бізнесів (лише з підключеним Telegram-ботом)
--  Запускається після 011. Можна запускати повторно.
--
--  • shop_applications: заявка магазину; подати можна лише з номером,
--    підтвердженим через бота (тоді в профілі є telegram_id)
--  • адмін схвалює заявку → створюється магазин, бот вітає власника
--  • активний магазин неможливий без підключеного Telegram у власника
--    (туди приходять звіти, від яких залежить, чи продовжуватиме бізнес)
--  • my_shops(): для кабінету бізнесу — базові цифри
-- =====================================================================

create or replace function public.has_telegram()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select telegram_id is not null and phone_verified_at is not null
                   from public.profiles where id = auth.uid()), false)
$$;
grant execute on function public.has_telegram() to authenticated;

create table if not exists public.shop_applications (
  id          bigint generated always as identity primary key,
  user_id     uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  name        text not null check (char_length(name) between 2 and 80),
  address     text not null check (char_length(address) between 3 and 150),
  phone       text not null check (char_length(phone) between 6 and 30),
  hours       text check (hours is null or char_length(hours) <= 100),
  goods       text check (goods is null or char_length(goods) <= 300),
  source      text not null default 'manual' check (source in ('website', 'prom', 'crm', 'table', 'manual')),
  source_url  text check (source_url is null or char_length(source_url) <= 500),
  comment     text check (comment is null or char_length(comment) <= 1000),
  status      text not null default 'pending' check (status in ('pending', 'approved', 'rejected')),
  shop_id     int references public.shops(id) on delete set null,
  created_at  timestamptz not null default now(),
  decided_at  timestamptz
);
create index if not exists shop_applications_status_idx on public.shop_applications (status, created_at desc);
alter table public.shop_applications enable row level security;

drop policy if exists "apps read own" on public.shop_applications;
create policy "apps read own" on public.shop_applications for select
  using (user_id = auth.uid() or public.is_admin());
drop policy if exists "apps insert own" on public.shop_applications;
create policy "apps insert own" on public.shop_applications for insert
  with check (user_id = auth.uid() and public.has_telegram() and not public.is_banned()
              and not exists (select 1 from public.shop_applications a
                              where a.user_id = auth.uid() and a.status = 'pending'));
drop policy if exists "apps admin update" on public.shop_applications;
create policy "apps admin update" on public.shop_applications for update
  using (public.is_admin()) with check (public.is_admin());

revoke all on public.shop_applications from anon;
grant select, insert on public.shop_applications to authenticated;
grant update (status, decided_at, shop_id) on public.shop_applications to authenticated;

-- Активний магазин — лише з Telegram у власника
create or replace function public.shops_require_telegram()
returns trigger language plpgsql set search_path = public as $$
begin
  if new.is_active and not exists (
    select 1 from public.profiles where id = new.owner_id and telegram_id is not null
  ) then
    raise exception 'OWNER_NO_TELEGRAM' using hint = 'Власник магазину має підключити Telegram-бота';
  end if;
  return new;
end $$;
drop trigger if exists shops_require_telegram on public.shops;
create trigger shops_require_telegram
  before insert or update of is_active, owner_id on public.shops
  for each row execute function public.shops_require_telegram();

-- Схвалення заявки адміном: створює магазин і вітає власника в боті
create or replace function public.admin_approve_application(p_id bigint)
returns int language plpgsql security definer set search_path = public as $$
declare a public.shop_applications; s_id int; base text; v_slug text; n int := 1;
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  select * into a from public.shop_applications where id = p_id and status = 'pending' for update;
  if not found then raise exception 'NOT_PENDING'; end if;

  base := lower(regexp_replace(translate(a.name,
    'абвгґдеєжзиіїйклмнопрстуфхцчшщьюяАБВГҐДЕЄЖЗИІЇЙКЛМНОПРСТУФХЦЧШЩЬЮЯ',
    'abvhgdeezzyiiiklmnoprstufhccss_uaABVHGDEEZZYIIIKLMNOPRSTUFHCCSS_UA'), '[^a-zA-Z0-9]+', '-', 'g'));
  base := trim(both '-' from base);
  if base = '' then base := 'shop'; end if;
  v_slug := base;
  while exists (select 1 from public.shops s where s.slug = v_slug) loop
    n := n + 1; v_slug := base || '-' || n;
  end loop;

  insert into public.shops (owner_id, slug, name, address, phone, hours, website, feed_type, feed_url, city_id)
  values (a.user_id, v_slug, a.name, a.address, a.phone, a.hours,
          case when a.source = 'website' then a.source_url end, a.source, null, 1)
  returning id into s_id;

  update public.shop_applications set status = 'approved', decided_at = now(), shop_id = s_id where id = p_id;
  perform public.call_bot(jsonb_build_object('type', 'shop_approved', 'shop_id', s_id));
  return s_id;
end $$;
revoke execute on function public.admin_approve_application(bigint) from public, anon;
grant execute on function public.admin_approve_application(bigint) to authenticated;

create or replace function public.admin_reject_application(p_id bigint)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  update public.shop_applications set status = 'rejected', decided_at = now()
   where id = p_id and status = 'pending';
end $$;
revoke execute on function public.admin_reject_application(bigint) from public, anon;
grant execute on function public.admin_reject_application(bigint) to authenticated;

-- Кабінет бізнесу: мої магазини з базовими цифрами за N днів
create or replace function public.my_shops(p_days int default 30)
returns table (id int, slug text, name text, address text, phone text, hours text,
               is_active boolean, last_sync_at timestamptz,
               views bigint, contacts bigint, active bigint)
language sql stable security definer set search_path = public as $$
  select s.id, s.slug, s.name, s.address, s.phone, s.hours, s.is_active, s.last_sync_at,
         (select count(*) from public.listing_events e
           where e.shop_id = s.id and e.kind = 'view' and e.created_at > now() - make_interval(days => greatest(p_days, 1))),
         (select count(*) from public.listing_events e
           where e.shop_id = s.id and e.kind = 'phone' and e.created_at > now() - make_interval(days => greatest(p_days, 1)))
         + (select count(*) from public.conversations c join public.listings l on l.id = c.listing_id
             where l.shop_id = s.id and c.created_at > now() - make_interval(days => greatest(p_days, 1))),
         (select count(*) from public.listings l where l.shop_id = s.id and l.status = 'active')
    from public.shops s
   where s.owner_id = auth.uid()
   order by s.id
$$;
revoke execute on function public.my_shops(int) from public, anon;
grant execute on function public.my_shops(int) to authenticated;
