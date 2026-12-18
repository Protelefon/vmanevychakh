-- =====================================================================
--  ВМаневичах — схема бази даних (Supabase / PostgreSQL)
--  Як запустити: Supabase → SQL Editor → New query → вставити весь файл → Run
--  Файл можна запускати повторно: він не дублює дані.
-- =====================================================================

-- ---------- ДОВІДНИКИ ----------

create table if not exists public.categories (
  id    serial primary key,
  slug  text unique not null,
  name  text not null,
  icon  text,
  sort  int  default 100
);

create table if not exists public.localities (
  id    serial primary key,
  name  text unique not null,
  sort  int  default 100
);

insert into public.categories (slug, name, icon, sort) values
  ('phones',      'Телефони',                 '📱', 10),
  ('electronics', 'Електроніка й техніка',     '💻', 20),
  ('auto',        'Авто',                     '🚗', 30),
  ('parts',       'Запчастини',               '🔧', 40),
  ('agro',        'Сільське господарство',     '🚜', 50),
  ('realty',      'Нерухомість',              '🏠', 60),
  ('home',        'Дім і сад',                '🛋️', 70),
  ('build',       'Будматеріали',             '🧱', 80),
  ('clothes',     'Одяг і взуття',            '👕', 90),
  ('kids',        'Дитячий світ',             '🧸', 100),
  ('animals',     'Тварини',                  '🐾', 110),
  ('hobby',       'Хобі, спорт, відпочинок',  '⚽', 120),
  ('jobs',        'Робота',                   '💼', 130),
  ('services',    'Послуги',                  '🛠️', 140),
  ('free',        'Віддам безкоштовно',       '🎁', 150),
  ('other',       'Інше',                     '📦', 999)
on conflict (slug) do nothing;

-- Стартовий список — доповнюй/виправляй прямо в таблиці localities
insert into public.localities (name, sort) values
  ('Маневичі', 1), ('Колки', 2), ('Прилісне', 10), ('Троянівка', 10),
  ('Городок', 10), ('Комарове', 10), ('Кукли', 10), ('Карасин', 10),
  ('Цміни', 10), ('Оконськ', 10), ('Інше село району', 900)
on conflict (name) do nothing;

-- ---------- ПРОФІЛІ ----------

create table if not exists public.profiles (
  id          uuid primary key references auth.users(id) on delete cascade,
  name        text,
  avatar_url  text,
  phone       text,          -- необов'язково; якщо заповнено — показується в оголошеннях
  locality    text,
  is_admin    boolean not null default false,
  is_banned   boolean not null default false,
  created_at  timestamptz not null default now()
);

-- Профіль створюється автоматично при першому вході через Google
create or replace function public.handle_new_user()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  insert into public.profiles (id, name, avatar_url)
  values (new.id,
          coalesce(new.raw_user_meta_data->>'full_name', new.raw_user_meta_data->>'name', 'Користувач'),
          new.raw_user_meta_data->>'avatar_url')
  on conflict (id) do nothing;
  return new;
end $$;

drop trigger if exists on_auth_user_created on auth.users;
create trigger on_auth_user_created
  after insert on auth.users
  for each row execute function public.handle_new_user();

-- Допоміжні перевірки (security definer, щоб не було рекурсії в RLS)
create or replace function public.is_admin()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select is_admin from public.profiles where id = auth.uid()), false)
$$;

create or replace function public.is_banned()
returns boolean language sql stable security definer set search_path = public as $$
  select coalesce((select is_banned from public.profiles where id = auth.uid()), false)
$$;

-- Звичайний користувач не може сам зробити себе адміном чи зняти бан
create or replace function public.protect_profile_flags()
returns trigger language plpgsql as $$
begin
  if current_user in ('anon','authenticated') and not public.is_admin() then
    new.is_admin  := old.is_admin;
    new.is_banned := old.is_banned;
  end if;
  return new;
end $$;

drop trigger if exists protect_profile_flags on public.profiles;
create trigger protect_profile_flags
  before update on public.profiles
  for each row execute function public.protect_profile_flags();

-- ---------- ОГОЛОШЕННЯ ----------

create table if not exists public.listings (
  id             bigint generated always as identity primary key,
  user_id        uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  category_id    int references public.categories(id),
  title          text not null check (char_length(title) between 3 and 100),
  description    text check (char_length(description) <= 5000),
  price          numeric(12,2) check (price is null or price >= 0),
  is_negotiable  boolean not null default false,
  condition      text check (condition in ('new','used')),
  locality       text not null default 'Маневичі',
  photos         text[] not null default '{}',
  status         text not null default 'active'
                 check (status in ('active','sold','hidden','blocked')),
  views          int not null default 0,
  created_at     timestamptz not null default now(),
  updated_at     timestamptz not null default now()
);

create index if not exists listings_feed_idx     on public.listings (status, created_at desc);
create index if not exists listings_category_idx on public.listings (category_id);
create index if not exists listings_user_idx     on public.listings (user_id);

-- Власник не може сам розблокувати заблоковане модератором оголошення
create or replace function public.listings_before_update()
returns trigger language plpgsql as $$
begin
  if current_user in ('anon','authenticated') and not public.is_admin() then
    if old.status = 'blocked' then
      new.status := 'blocked';
    elsif new.status = 'blocked' then
      new.status := old.status;
    end if;
    new.user_id := old.user_id;
    new.views   := old.views;
  end if;
  new.updated_at := now();
  return new;
end $$;

drop trigger if exists listings_before_update on public.listings;
create trigger listings_before_update
  before update on public.listings
  for each row execute function public.listings_before_update();

-- Лічильник переглядів
create or replace function public.increment_views(p_listing_id bigint)
returns void language sql security definer set search_path = public as $$
  update public.listings set views = views + 1
  where id = p_listing_id and status = 'active'
$$;

-- ---------- ЧАТИ ----------

create table if not exists public.conversations (
  id               bigint generated always as identity primary key,
  listing_id       bigint not null references public.listings(id) on delete cascade,
  buyer_id         uuid not null references public.profiles(id) on delete cascade,
  seller_id        uuid not null references public.profiles(id) on delete cascade,
  created_at       timestamptz not null default now(),
  last_message_at  timestamptz not null default now(),
  unique (listing_id, buyer_id),
  check (buyer_id <> seller_id)
);

alter table public.conversations add column if not exists last_message text;

create index if not exists conversations_buyer_idx  on public.conversations (buyer_id, last_message_at desc);
create index if not exists conversations_seller_idx on public.conversations (seller_id, last_message_at desc);

create table if not exists public.messages (
  id               bigint generated always as identity primary key,
  conversation_id  bigint not null references public.conversations(id) on delete cascade,
  sender_id        uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  body             text not null check (char_length(body) between 1 and 2000),
  created_at       timestamptz not null default now(),
  read_at          timestamptz
);

create index if not exists messages_conv_idx on public.messages (conversation_id, created_at);

create or replace function public.is_participant(p_conversation_id bigint)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.conversations
    where id = p_conversation_id and auth.uid() in (buyer_id, seller_id)
  )
$$;

create or replace function public.touch_conversation()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.conversations
  set last_message_at = new.created_at,
      last_message    = left(new.body, 120)
  where id = new.conversation_id;
  return new;
end $$;

drop trigger if exists messages_touch_conversation on public.messages;
create trigger messages_touch_conversation
  after insert on public.messages
  for each row execute function public.touch_conversation();

-- Позначити повідомлення співрозмовника прочитаними
create or replace function public.mark_read(p_conversation_id bigint)
returns void language sql security definer set search_path = public as $$
  update public.messages set read_at = now()
  where conversation_id = p_conversation_id
    and sender_id <> auth.uid()
    and read_at is null
    and public.is_participant(p_conversation_id)
$$;

-- Кількість непрочитаних (для значка в шапці)
create or replace function public.unread_count()
returns int language sql stable security definer set search_path = public as $$
  select count(*)::int from public.messages m
  join public.conversations c on c.id = m.conversation_id
  where auth.uid() in (c.buyer_id, c.seller_id)
    and m.sender_id <> auth.uid()
    and m.read_at is null
$$;

-- ---------- СКАРГИ ----------

create table if not exists public.reports (
  id           bigint generated always as identity primary key,
  listing_id   bigint not null references public.listings(id) on delete cascade,
  reporter_id  uuid not null default auth.uid() references public.profiles(id) on delete cascade,
  reason       text not null check (char_length(reason) between 3 and 500),
  resolved     boolean not null default false,
  created_at   timestamptz not null default now()
);

-- =====================================================================
--  ПРАВИЛА ДОСТУПУ (Row Level Security)
-- =====================================================================

alter table public.categories    enable row level security;
alter table public.localities    enable row level security;
alter table public.profiles      enable row level security;
alter table public.listings      enable row level security;
alter table public.conversations enable row level security;
alter table public.messages      enable row level security;
alter table public.reports       enable row level security;

-- Довідники: читають усі, змінює адмін
drop policy if exists "categories read" on public.categories;
create policy "categories read"  on public.categories for select using (true);
drop policy if exists "categories admin" on public.categories;
create policy "categories admin" on public.categories for all using (public.is_admin()) with check (public.is_admin());

drop policy if exists "localities read" on public.localities;
create policy "localities read"  on public.localities for select using (true);
drop policy if exists "localities admin" on public.localities;
create policy "localities admin" on public.localities for all using (public.is_admin()) with check (public.is_admin());

-- Профілі: публічні (ім'я, фото, телефон якщо вказаний), редагує власник або адмін
drop policy if exists "profiles read" on public.profiles;
create policy "profiles read"   on public.profiles for select using (true);
drop policy if exists "profiles update" on public.profiles;
create policy "profiles update" on public.profiles for update
  using (id = auth.uid() or public.is_admin())
  with check (id = auth.uid() or public.is_admin());

-- Оголошення
drop policy if exists "listings read" on public.listings;
create policy "listings read" on public.listings for select
  using (status in ('active','sold') or user_id = auth.uid() or public.is_admin());

drop policy if exists "listings insert" on public.listings;
create policy "listings insert" on public.listings for insert
  with check (user_id = auth.uid() and not public.is_banned() and status = 'active');

drop policy if exists "listings update" on public.listings;
create policy "listings update" on public.listings for update
  using (user_id = auth.uid() or public.is_admin())
  with check (user_id = auth.uid() or public.is_admin());

drop policy if exists "listings delete" on public.listings;
create policy "listings delete" on public.listings for delete
  using (user_id = auth.uid() or public.is_admin());

-- Розмови: бачать лише учасники; починає покупець
drop policy if exists "conversations read" on public.conversations;
create policy "conversations read" on public.conversations for select
  using (auth.uid() in (buyer_id, seller_id));

drop policy if exists "conversations insert" on public.conversations;
create policy "conversations insert" on public.conversations for insert
  with check (
    buyer_id = auth.uid()
    and not public.is_banned()
    and seller_id = (select l.user_id from public.listings l
                     where l.id = listing_id and l.status = 'active')
  );

-- Повідомлення: читають і пишуть лише учасники
drop policy if exists "messages read" on public.messages;
create policy "messages read" on public.messages for select
  using (public.is_participant(conversation_id));

drop policy if exists "messages insert" on public.messages;
create policy "messages insert" on public.messages for insert
  with check (sender_id = auth.uid() and not public.is_banned()
              and public.is_participant(conversation_id));

-- Скарги: подає будь-хто з акаунтом, бачить і закриває адмін
drop policy if exists "reports insert" on public.reports;
create policy "reports insert" on public.reports for insert
  with check (reporter_id = auth.uid());
drop policy if exists "reports admin" on public.reports;
create policy "reports admin" on public.reports for all
  using (public.is_admin()) with check (public.is_admin());

-- Доступ ролей API до таблиць (що саме можна — вирішують правила RLS вище)
grant usage on schema public to anon, authenticated;
grant select on public.categories, public.localities, public.profiles, public.listings to anon;
grant select, insert, update, delete on all tables in schema public to authenticated;
grant usage, select on all sequences in schema public to authenticated;
grant execute on function public.increment_views(bigint) to anon, authenticated;
grant execute on function public.mark_read(bigint), public.unread_count() to authenticated;

-- =====================================================================
--  ФОТО (Storage): публічний бакет, кожен пише лише у свою папку <user_id>/...
-- =====================================================================

insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('listing-photos', 'listing-photos', true, 5242880,
        array['image/jpeg','image/png','image/webp'])
on conflict (id) do nothing;

drop policy if exists "photos read" on storage.objects;
create policy "photos read" on storage.objects for select
  using (bucket_id = 'listing-photos');

drop policy if exists "photos upload own folder" on storage.objects;
create policy "photos upload own folder" on storage.objects for insert to authenticated
  with check (bucket_id = 'listing-photos'
              and (storage.foldername(name))[1] = auth.uid()::text
              and not public.is_banned());

drop policy if exists "photos delete own" on storage.objects;
create policy "photos delete own" on storage.objects for delete to authenticated
  using (bucket_id = 'listing-photos'
         and ((storage.foldername(name))[1] = auth.uid()::text or public.is_admin()));

-- =====================================================================
--  ЧАТ У РЕАЛЬНОМУ ЧАСІ
-- =====================================================================

do $$
begin
  alter publication supabase_realtime add table public.messages;
exception when duplicate_object then null;
end $$;

-- =====================================================================
--  ЗРОБИТИ СЕБЕ АДМІНОМ (після першого входу на сайт):
--  update public.profiles set is_admin = true
--  where id = (select id from auth.users where email = 'твоя_пошта@gmail.com');
-- =====================================================================
