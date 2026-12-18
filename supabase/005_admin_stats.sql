-- =====================================================================
--  ВМаневичах — статистика для адмінки: користувачі та оголошення
--  Функції повертають дані лише адміністратору (іншим — порожньо).
--  Можна запускати повторно.
-- =====================================================================

-- Користувачі: контакти, оголошення, перегляди, повідомлення
create or replace function public.admin_users()
returns table (
  id uuid, name text, avatar_url text, email text, phone text,
  phone_verified_at timestamptz, telegram boolean, notify_telegram boolean,
  is_admin boolean, is_banned boolean, max_active int,
  created_at timestamptz, last_sign_in_at timestamptz,
  listings_total int, listings_active int, listings_sold int,
  views_total int, chats_as_seller int, chats_as_buyer int,
  msgs_received int, msgs_sent int
)
language sql stable security definer set search_path = public as $$
  select
    p.id, p.name, p.avatar_url, u.email::text, p.phone,
    p.phone_verified_at, p.telegram_id is not null, p.notify_telegram,
    p.is_admin, p.is_banned, coalesce(p.max_active_listings, 30),
    p.created_at, u.last_sign_in_at,
    coalesce(l.total, 0), coalesce(l.active, 0), coalesce(l.sold, 0),
    coalesce(l.views, 0),
    (select count(*)::int from conversations c where c.seller_id = p.id),
    (select count(*)::int from conversations c where c.buyer_id = p.id),
    (select count(*)::int from messages m join conversations c on c.id = m.conversation_id
      where p.id in (c.buyer_id, c.seller_id) and m.sender_id <> p.id),
    (select count(*)::int from messages m where m.sender_id = p.id)
  from profiles p
  left join auth.users u on u.id = p.id
  left join lateral (
    select count(*)::int total,
           count(*) filter (where status = 'active')::int active,
           count(*) filter (where status = 'sold')::int sold,
           coalesce(sum(views), 0)::int views
    from listings where user_id = p.id
  ) l on true
  where public.is_admin()
  order by p.created_at desc
$$;

-- Оголошення зі статистикою (усі або одного користувача)
create or replace function public.admin_listings(p_user uuid default null)
returns table (
  id bigint, user_id uuid, user_name text, title text, status text, price numeric,
  photo text, created_at timestamptz, expires_at timestamptz, views int,
  chats int, msgs_from_buyers int, msgs_total int, last_message_at timestamptz, reports int
)
language sql stable security definer set search_path = public as $$
  select
    l.id, l.user_id, p.name, l.title, l.status, l.price,
    l.photos[1], l.created_at, l.expires_at, l.views,
    (select count(*)::int from conversations c where c.listing_id = l.id),
    (select count(*)::int from messages m join conversations c on c.id = m.conversation_id
      where c.listing_id = l.id and m.sender_id <> l.user_id),
    (select count(*)::int from messages m join conversations c on c.id = m.conversation_id
      where c.listing_id = l.id),
    (select max(c.last_message_at) from conversations c where c.listing_id = l.id
      and exists (select 1 from messages m where m.conversation_id = c.id)),
    (select count(*)::int from reports r where r.listing_id = l.id)
  from listings l
  left join profiles p on p.id = l.user_id
  where public.is_admin() and (p_user is null or l.user_id = p_user)
  order by l.created_at desc
$$;

-- Загальні цифри для верху адмінки
create or replace function public.admin_summary()
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'users',          (select count(*) from profiles),
    'users_verified', (select count(*) from profiles where phone_verified_at is not null),
    'users_today',    (select count(*) from profiles where created_at >= date_trunc('day', now() at time zone 'Europe/Kyiv') at time zone 'Europe/Kyiv'),
    'listings_active',(select count(*) from listings where status = 'active'),
    'listings_today', (select count(*) from listings where created_at >= date_trunc('day', now() at time zone 'Europe/Kyiv') at time zone 'Europe/Kyiv'),
    'views_total',    (select coalesce(sum(views), 0) from listings),
    'chats',          (select count(*) from conversations),
    'messages',       (select count(*) from messages),
    'reports_open',   (select count(*) from reports where not resolved)
  )
  where public.is_admin()
$$;

revoke execute on function public.admin_users(), public.admin_listings(uuid), public.admin_summary() from public, anon;
grant execute on function public.admin_users(), public.admin_listings(uuid), public.admin_summary() to authenticated;
