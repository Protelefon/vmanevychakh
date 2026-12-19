-- =====================================================================
--  УМаневичах — кілька міст на одній платформі
--  Запускається після 008. Можна запускати повторно.
--  Кожне місто: свій заголовок (УМаневичах, УКовелі…), населені пункти,
--  оголошення й магазини. Наразі одне місто — Маневичі (id = 1).
-- =====================================================================

create table if not exists public.cities (
  id         int primary key,
  slug       text not null unique,
  title      text not null,          -- «УМаневичах»
  where_text text not null,          -- «у Маневичах та районі»
  is_active  boolean not null default true,
  created_at timestamptz not null default now()
);
alter table public.cities enable row level security;
drop policy if exists "cities read" on public.cities;
create policy "cities read" on public.cities for select using (true);
grant select on public.cities to anon, authenticated;

insert into public.cities (id, slug, title, where_text)
values (1, 'manevychi', 'УМаневичах', 'у Маневичах та районі')
on conflict (id) do update set title = excluded.title, where_text = excluded.where_text;

alter table public.localities add column if not exists city_id int not null default 1 references public.cities(id);
alter table public.listings   add column if not exists city_id int not null default 1 references public.cities(id);
alter table public.shops      add column if not exists city_id int not null default 1 references public.cities(id);

create index if not exists listings_city_feed_idx on public.listings (city_id, status, created_at desc);
create index if not exists localities_city_idx    on public.localities (city_id);

grant select (city_id) on public.shops to anon, authenticated;

-- Місто оголошення береться з населеного пункту (якщо такий є в довіднику);
-- товари магазину — з міста магазину
create or replace function public.listings_set_city()
returns trigger language plpgsql set search_path = public as $$
declare c int;
begin
  if new.shop_id is not null then
    select city_id into c from public.shops where id = new.shop_id;
  else
    select city_id into c from public.localities where name = new.locality order by city_id limit 1;
  end if;
  if c is not null then new.city_id := c; end if;
  return new;
end $$;

drop trigger if exists listings_set_city on public.listings;
create trigger listings_set_city
  before insert or update of locality, shop_id, city_id on public.listings
  for each row execute function public.listings_set_city();
