-- =====================================================================
--  УМаневичах — повні дані товарів магазинів: усі фото й опис із картки товару
--  Запускається після 013. Можна запускати повторно.
--  shop_text          — опис товару з сайту магазину
--  details_checked_at — коли востаннє забирали фото й опис (оновлюємо раз на 3 дні)
-- =====================================================================
alter table public.listings add column if not exists shop_text text
  check (shop_text is null or char_length(shop_text) <= 4000);
alter table public.listings add column if not exists details_checked_at timestamptz;
