-- =====================================================================
--  ВМаневичах — підрозділи категорій (Аксесуари → Чохли, Скло, Зарядки…)
--  Запускається після 006. Можна запускати повторно.
-- =====================================================================

alter table public.listings add column if not exists subcategory text
  check (subcategory is null or char_length(subcategory) <= 40);

create index if not exists listings_subcat_idx
  on public.listings (category_id, subcategory, status, created_at desc);

-- Кількість активних оголошень у підрозділах категорії (для кнопок-фільтрів)
create or replace function public.subcategory_counts(p_category_id int)
returns table (subcategory text, n bigint)
language sql stable security definer set search_path = public as $$
  select l.subcategory, count(*)
  from public.listings l
  where l.category_id = p_category_id and l.status = 'active' and l.subcategory is not null
  group by l.subcategory
$$;
grant execute on function public.subcategory_counts(int) to anon, authenticated;
