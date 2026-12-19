-- =====================================================================
--  ВМаневичах — для товарів магазинів: ціна в магазині + дешевша ціна на сайті магазину
--  Запускається після 007. Можна запускати повторно.
--  price        — ціна в магазині (показується як основна)
--  online_price — ціна при замовленні на сайті магазину (якщо нижча)
--  external_url — посилання на товар на сайті магазину
--  Показуються на сайті лише для оголошень магазинів (shop_id не порожній).
-- =====================================================================

alter table public.listings add column if not exists online_price numeric(12,2)
  check (online_price is null or online_price >= 0);
alter table public.listings add column if not exists external_url text
  check (external_url is null or external_url like 'https://%');
