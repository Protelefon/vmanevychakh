-- =====================================================================
--  ВМаневичах — підтвердження номера телефону через Telegram-бота
--  Запускається після schema.sql. Можна запускати повторно.
-- =====================================================================

-- Нові поля профілю
alter table public.profiles add column if not exists phone_verified_at timestamptz;
alter table public.profiles add column if not exists telegram_id      bigint;
alter table public.profiles add column if not exists show_phone       boolean not null default true;

-- Номери, вписані вручну до цієї зміни, не підтверджені — прибираємо
update public.profiles set phone = null where phone_verified_at is null and phone is not null;

-- Один підтверджений номер = один акаунт
create unique index if not exists profiles_verified_phone_uniq
  on public.profiles (phone) where phone_verified_at is not null;

-- Разові посилання на бота
create table if not exists public.phone_verifications (
  token       uuid primary key default gen_random_uuid(),
  user_id     uuid not null references public.profiles(id) on delete cascade,
  chat_id     bigint,
  created_at  timestamptz not null default now(),
  used_at     timestamptz
);
create index if not exists phone_verifications_chat_idx on public.phone_verifications (chat_id, created_at desc);
alter table public.phone_verifications enable row level security;
-- політик немає: таблицю бачать лише функції бази й Telegram-бот (service role)

-- Користувач не може сам змінити номер чи статус підтвердження
create or replace function public.protect_profile_flags()
returns trigger language plpgsql as $$
begin
  if current_user in ('anon','authenticated') and not public.is_admin() then
    new.is_admin          := old.is_admin;
    new.is_banned         := old.is_banned;
    new.phone             := old.phone;
    new.phone_verified_at := old.phone_verified_at;
    new.telegram_id       := old.telegram_id;
  end if;
  return new;
end $$;

create or replace function public.is_phone_verified()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select phone_verified_at is not null from public.profiles where id = auth.uid()), false)
$$;

-- Почати підтвердження: повертає разовий токен для посилання t.me/<бот>?start=<токен>
create or replace function public.start_phone_verification()
returns uuid language plpgsql volatile security definer set search_path = public as $$
declare t uuid;
begin
  if auth.uid() is null then raise exception 'not signed in'; end if;
  delete from public.phone_verifications
   where user_id = auth.uid() and used_at is null;
  insert into public.phone_verifications (user_id) values (auth.uid()) returning token into t;
  return t;
end $$;

-- Свій номер (для сторінки профілю)
create or replace function public.my_phone()
returns text language sql stable security definer set search_path = public as $$
  select phone from public.profiles where id = auth.uid()
$$;

-- Номер продавця — лише підтверджений і лише якщо він дозволив його показувати
create or replace function public.get_listing_phone(p_listing_id bigint)
returns text language sql stable security definer set search_path = public as $$
  select p.phone
  from public.listings l join public.profiles p on p.id = l.user_id
  where l.id = p_listing_id and l.status in ('active','sold')
    and p.show_phone and p.phone_verified_at is not null
$$;

-- Телефон і Telegram ID більше не видно через звичайне читання профілів
revoke select on public.profiles from anon, authenticated;
grant select (id, name, avatar_url, locality, is_admin, is_banned, created_at, phone_verified_at, show_phone)
  on public.profiles to anon, authenticated;

grant execute on function public.start_phone_verification(), public.my_phone(), public.is_phone_verified() to authenticated;
grant execute on function public.get_listing_phone(bigint) to anon, authenticated;

-- Подавати оголошення можна лише з підтвердженим номером
drop policy if exists "listings insert" on public.listings;
create policy "listings insert" on public.listings for insert
  with check (user_id = auth.uid() and not public.is_banned()
              and public.is_phone_verified() and status = 'active');
