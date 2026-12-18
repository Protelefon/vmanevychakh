-- =====================================================================
--  ВМаневичах — ліміти оголошень, автоархів, сповіщення в Telegram
--  Запускається після schema.sql і 002_phone_verification.sql.
--  Можна запускати повторно.
--
--  • до 30 активних оголошень на людину (адмін може дати комусь більше:
--    profiles.max_active_listings — заготовка для бізнесів)
--  • оголошення показується 60 днів, потім іде в «Завершені»;
--    кнопка «Продовжити» повертає його ще на 60 днів
--  • до 8 фото — перевіряє сама база, і лише зі своєї папки
--  • не можна подати те саме оголошення (та сама назва) двічі
--  • нове повідомлення в чаті та «оголошення скоро завершиться» —
--    сповіщення в Telegram через бота
-- =====================================================================

create extension if not exists pg_net  with schema extensions;
create extension if not exists pg_cron with schema pg_catalog;

-- ---------- Службові налаштування (бачить лише база і бот) ----------

create table if not exists public.app_internal (
  key   text primary key,
  value text not null
);
alter table public.app_internal enable row level security;
revoke all on public.app_internal from anon, authenticated;

insert into public.app_internal (key, value) values
  ('notify_secret', replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '')),
  ('bot_function_url', 'https://tddwhtughqqfzjduymgi.supabase.co/functions/v1/telegram-webhook')
on conflict (key) do nothing;

-- ---------- Профілі ----------

alter table public.profiles add column if not exists notify_telegram     boolean not null default true;
alter table public.profiles add column if not exists max_active_listings int check (max_active_listings is null or max_active_listings >= 0);

-- Користувач не може сам змінити номер, статус підтвердження чи свій ліміт
create or replace function public.protect_profile_flags()
returns trigger language plpgsql as $$
begin
  if current_user in ('anon','authenticated') and not public.is_admin() then
    new.is_admin            := old.is_admin;
    new.is_banned           := old.is_banned;
    new.phone               := old.phone;
    new.phone_verified_at   := old.phone_verified_at;
    new.telegram_id         := old.telegram_id;
    new.max_active_listings := old.max_active_listings;
  end if;
  return new;
end $$;

grant select (id, name, avatar_url, locality, is_admin, is_banned, created_at, phone_verified_at, show_phone)
  on public.profiles to anon, authenticated;

-- Мої налаштування для сторінки «Моє»
create or replace function public.my_settings()
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'telegram_connected', p.telegram_id is not null,
    'notify_telegram',    p.notify_telegram,
    'max_active',         coalesce(p.max_active_listings, 30),
    'active_count',       (select count(*) from public.listings l where l.user_id = p.id and l.status = 'active')
  )
  from public.profiles p where p.id = auth.uid()
$$;

create or replace function public.set_notify_telegram(p_on boolean)
returns void language sql security definer set search_path = public as $$
  update public.profiles set notify_telegram = p_on where id = auth.uid()
$$;

-- ---------- Оголошення: нові поля й обмеження ----------

alter table public.listings add column if not exists expires_at         timestamptz;
alter table public.listings add column if not exists expiry_notified_at timestamptz;
update public.listings set expires_at = now() + interval '60 days' where expires_at is null;
alter table public.listings alter column expires_at set default now() + interval '60 days';
alter table public.listings alter column expires_at set not null;

alter table public.listings drop constraint if exists listings_status_check;
alter table public.listings add constraint listings_status_check
  check (status in ('active','sold','hidden','blocked','expired'));

alter table public.listings drop constraint if exists listings_photos_max;
alter table public.listings add constraint listings_photos_max
  check (coalesce(array_length(photos, 1), 0) <= 8);

create index if not exists listings_expiry_idx on public.listings (status, expires_at);

-- «iPhone 11, 64GB!» і «iphone 11 64gb» — однакова назва
create or replace function public.norm_title(t text)
returns text language sql immutable as $$
  select regexp_replace(lower(coalesce(t, '')), '[^[:alnum:]]+', '', 'g')
$$;

-- Ліміт людини (поле max_active_listings не видно через API, тому через security definer)
create or replace function public.listing_limit_for(p_user uuid)
returns int language sql stable security definer set search_path = public as $$
  select coalesce((select max_active_listings from public.profiles where id = p_user), 30)
$$;

-- Без security definer: current_user має показувати, хто саме змінює (клієнт чи база)
create or replace function public.listings_guard()
returns trigger language plpgsql set search_path = public as $$
declare
  is_client  boolean := current_user in ('anon','authenticated');
  privileged boolean := public.is_admin();
  lim        int;
  cnt        int;
  p          text;
begin
  -- Термін показу: клієнт сам його не ставить і не подовжує (лише кнопкою «Продовжити»)
  if tg_op = 'INSERT' then
    if is_client or new.expires_at is null then
      new.expires_at := now() + interval '60 days';
    end if;
    new.expiry_notified_at := null;
  elsif is_client then
    new.expires_at         := old.expires_at;
    new.expiry_notified_at := old.expiry_notified_at;
    -- «Завершене» знову активним робиться лише через «Продовжити»
    if old.status = 'expired' and new.status = 'active' then
      new.status := 'expired';
    end if;
  end if;

  -- Повторна активація проданого/прихованого — з новим терміном, якщо старий минув
  if tg_op = 'UPDATE' and new.status = 'active' and old.status <> 'active' and new.expires_at < now() then
    new.expires_at := now() + interval '60 days';
    new.expiry_notified_at := null;
  end if;

  -- Фото лише зі своєї папки
  if is_client and not privileged then
    foreach p in array coalesce(new.photos, '{}') loop
      if split_part(p, '/', 1) <> new.user_id::text then
        raise exception 'BAD_PHOTO_PATH' using hint = 'Фото має бути завантажене з вашого акаунта';
      end if;
    end loop;
  end if;

  if privileged or new.status <> 'active' then
    return new;
  end if;

  -- Ліміт активних оголошень (перевіряємо, коли оголошення стає активним)
  if tg_op = 'INSERT' or old.status <> 'active' then
    lim := public.listing_limit_for(new.user_id);
    select count(*) into cnt from public.listings
      where user_id = new.user_id and status = 'active' and id <> coalesce(new.id, -1);
    if cnt >= lim then
      raise exception 'LIMIT_ACTIVE:%', lim
        using hint = 'Досягнуто ліміт активних оголошень';
    end if;
  end if;

  -- Дублікати: та сама назва серед своїх активних / прихованих
  if tg_op = 'INSERT' or old.status <> 'active' or public.norm_title(old.title) <> public.norm_title(new.title) then
    if exists (
      select 1 from public.listings
      where user_id = new.user_id and status in ('active','hidden')
        and id <> coalesce(new.id, -1)
        and public.norm_title(title) = public.norm_title(new.title)
    ) then
      raise exception 'DUPLICATE_LISTING' using hint = 'У вас уже є оголошення з такою назвою';
    end if;
  end if;

  return new;
end $$;

drop trigger if exists listings_guard on public.listings;
create trigger listings_guard
  before insert or update on public.listings
  for each row execute function public.listings_guard();

-- Кнопка «Продовжити»: ще 60 днів від сьогодні
create or replace function public.renew_listing(p_listing_id bigint)
returns timestamptz language plpgsql security definer set search_path = public as $$
declare res timestamptz;
begin
  update public.listings
     set status = 'active',
         expires_at = now() + interval '60 days',
         expiry_notified_at = null
   where id = p_listing_id and user_id = auth.uid() and status in ('active','expired')
  returning expires_at into res;
  if res is null then raise exception 'NOT_RENEWABLE'; end if;
  return res;
end $$;

grant execute on function public.my_settings(), public.set_notify_telegram(boolean), public.renew_listing(bigint) to authenticated;

-- ---------- Автоархів: щогодини переводимо прострочені в «Завершені» ----------

create or replace function public.expire_listings()
returns int language sql security definer set search_path = public as $$
  with x as (
    update public.listings set status = 'expired'
    where status = 'active' and expires_at < now()
    returning 1
  ) select count(*)::int from x
$$;
revoke execute on function public.expire_listings() from public, anon, authenticated;

-- ---------- Виклик бота з бази ----------

create or replace function public.call_bot(payload jsonb)
returns void language plpgsql security definer set search_path = public as $$
declare u text; s text;
begin
  select value into u from public.app_internal where key = 'bot_function_url';
  select value into s from public.app_internal where key = 'notify_secret';
  perform net.http_post(
    url     := u,
    body    := payload,
    headers := jsonb_build_object('Content-Type', 'application/json', 'x-vm-internal', s),
    timeout_milliseconds := 10000
  );
exception when others then
  -- сповіщення ніколи не повинно ламати відправку повідомлення
  raise warning 'call_bot failed: %', sqlerrm;
end $$;
revoke execute on function public.call_bot(jsonb) from public, anon, authenticated;

create or replace function public.notify_new_message()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  perform public.call_bot(jsonb_build_object('type', 'new_message', 'message_id', new.id));
  return new;
end $$;

drop trigger if exists messages_notify on public.messages;
create trigger messages_notify
  after insert on public.messages
  for each row execute function public.notify_new_message();

-- ---------- Розклад ----------

do $$
begin
  perform cron.unschedule('vm-expire-listings');
exception when others then null;
end $$;
select cron.schedule('vm-expire-listings', '7 * * * *', 'select public.expire_listings()');

do $$
begin
  perform cron.unschedule('vm-expiry-reminders');
exception when others then null;
end $$;
-- щодня о 08:15 UTC (10:15 за Києвом взимку)
select cron.schedule('vm-expiry-reminders', '15 8 * * *',
  $$select public.call_bot('{"type":"expiring"}'::jsonb)$$);

select public.expire_listings();
