-- =====================================================================
--  УМаневичах — статистика для магазинів і щомісячний звіт у Telegram
--  Запускається після 009. Можна запускати повторно.
--
--  • listing_events: перегляди, натискання на номер, переходи на сайт магазину,
--    час на сторінці товару, відкриття сторінки магазину
--  • shop_report(): цифри магазину за період (бачить адмін і власник магазину)
--  • 1-го числа кожного місяця бот надсилає власнику магазину звіт за минулий місяць
--  • admin_send_shop_report(): кнопка в адмінці «Надіслати звіт зараз»
-- =====================================================================

create table if not exists public.listing_events (
  id          bigint generated always as identity primary key,
  listing_id  bigint references public.listings(id) on delete cascade,
  shop_id     int references public.shops(id) on delete cascade,
  kind        text not null check (kind in ('view', 'phone', 'site', 'time', 'shop_view')),
  seconds     int check (seconds is null or seconds between 0 and 1800),
  session     text check (session is null or char_length(session) <= 40),
  created_at  timestamptz not null default now()
);
create index if not exists listing_events_shop_idx    on public.listing_events (shop_id, created_at);
create index if not exists listing_events_listing_idx on public.listing_events (listing_id, created_at);
create index if not exists listing_events_dedupe_idx  on public.listing_events (session, kind, listing_id, created_at desc);
alter table public.listing_events enable row level security;
revoke all on public.listing_events from anon, authenticated;

-- Запис події з сайту. Повтори від того самого відвідувача протягом 30 хв не рахуються,
-- власник не накручує статистику сам собі.
create or replace function public.track_event(
  p_kind text, p_listing_id bigint default null, p_shop_id int default null,
  p_seconds int default null, p_session text default null)
returns void language plpgsql security definer set search_path = public as $$
declare v_shop int; v_owner uuid; v_sec int := null;
begin
  if p_kind not in ('view', 'phone', 'site', 'time', 'shop_view') then return; end if;
  if p_session is null or char_length(p_session) not between 8 and 40 then return; end if;

  if p_listing_id is not null then
    select shop_id, user_id into v_shop, v_owner from public.listings
     where id = p_listing_id and status = 'active';
    if not found then return; end if;
  elsif p_shop_id is not null then
    select id, owner_id into v_shop, v_owner from public.shops where id = p_shop_id and is_active;
    if not found then return; end if;
  else
    return;
  end if;

  if auth.uid() is not null and auth.uid() = v_owner then return; end if;

  if p_kind = 'time' then
    v_sec := least(greatest(coalesce(p_seconds, 0), 0), 1800);
    if v_sec < 2 then return; end if;
  elsif exists (
    select 1 from public.listing_events
     where session = p_session and kind = p_kind
       and listing_id is not distinct from p_listing_id
       and (p_listing_id is not null or shop_id = v_shop)
       and created_at > now() - interval '30 minutes'
  ) then
    return;
  end if;

  insert into public.listing_events (listing_id, shop_id, kind, seconds, session)
  values (p_listing_id, v_shop, p_kind, v_sec, p_session);
end $$;
grant execute on function public.track_event(text, bigint, int, int, text) to anon, authenticated;

-- Звіт магазину за період
create or replace function public.shop_report(p_shop_id int, p_from timestamptz, p_to timestamptz)
returns json language plpgsql stable security definer set search_path = public as $$
declare r json;
begin
  -- current_user у security definer — це власник функції, тому дивимось роль запиту
  if coalesce(current_setting('role', true), 'none') in ('anon', 'authenticated') and not public.is_admin()
     and not exists (select 1 from public.shops where id = p_shop_id and owner_id = auth.uid()) then
    return null;
  end if;

  with ev as (
    select * from public.listing_events
     where shop_id = p_shop_id and created_at >= p_from and created_at < p_to
  )
  select json_build_object(
    'shop',        (select name from public.shops where id = p_shop_id),
    'from',        p_from,
    'to',          p_to,
    'views',       (select count(*) from ev where kind = 'view'),
    'visitors',    (select count(distinct session) from ev where kind in ('view', 'shop_view')),
    'shop_views',  (select count(*) from ev where kind = 'shop_view'),
    'phone',       (select count(*) from ev where kind = 'phone'),
    'site',        (select count(*) from ev where kind = 'site'),
    'seconds',     (select coalesce(sum(seconds), 0) from ev where kind = 'time'),
    'chats',       (select count(*) from public.conversations c join public.listings l on l.id = c.listing_id
                     where l.shop_id = p_shop_id and c.created_at >= p_from and c.created_at < p_to),
    'active',      (select count(*) from public.listings where shop_id = p_shop_id and status = 'active'),
    'top_views',   (select coalesce(json_agg(t), '[]') from (
                      select l.id, l.title, count(*) n from ev join public.listings l on l.id = ev.listing_id
                       where ev.kind = 'view' group by l.id, l.title order by n desc limit 10) t),
    'top_phone',   (select coalesce(json_agg(t), '[]') from (
                      select l.id, l.title, count(*) n from ev join public.listings l on l.id = ev.listing_id
                       where ev.kind = 'phone' group by l.id, l.title order by n desc limit 5) t)
  ) into r;
  return r;
end $$;
revoke execute on function public.shop_report(int, timestamptz, timestamptz) from public, anon;
grant execute on function public.shop_report(int, timestamptz, timestamptz) to authenticated, service_role;

-- Для адмінки: усі магазини з цифрами за останні N днів
create or replace function public.admin_shops(p_days int default 30)
returns table (id int, slug text, name text, owner_name text, owner_telegram boolean,
               last_sync_at timestamptz, report json)
language sql stable security definer set search_path = public as $$
  select s.id, s.slug, s.name, p.name, p.telegram_id is not null, s.last_sync_at,
         public.shop_report(s.id, now() - make_interval(days => greatest(p_days, 1)), now())
    from public.shops s join public.profiles p on p.id = s.owner_id
   where public.is_admin()
   order by s.id
$$;
revoke execute on function public.admin_shops(int) from public, anon;
grant execute on function public.admin_shops(int) to authenticated;

-- Кнопка «Надіслати звіт зараз» (за останні 30 днів)
create or replace function public.admin_send_shop_report(p_shop_id int)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  perform public.call_bot(jsonb_build_object('type', 'shop_reports', 'shop_id', p_shop_id, 'period', 'last_30'));
end $$;
revoke execute on function public.admin_send_shop_report(int) from public, anon;
grant execute on function public.admin_send_shop_report(int) to authenticated;

-- Щомісячна розсилка: 1-го числа о 07:20 UTC (09:20 за Києвом узимку)
do $$
begin
  perform cron.unschedule('vm-shop-reports');
exception when others then null;
end $$;
select cron.schedule('vm-shop-reports', '20 7 1 * *',
  $$select public.call_bot('{"type":"shop_reports","period":"last_month"}'::jsonb)$$);
