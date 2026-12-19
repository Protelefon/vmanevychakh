-- =====================================================================
--  УМаневичах — щотижневі звіти магазинам + вибір періоду для кнопки в адмінці
--  Запускається після 010. Можна запускати повторно.
--  • щопонеділка о 07:10 UTC (09:10 за Києвом узимку) — звіт за минулий тиждень
--  • 1-го числа — підсумок місяця (розклад із 010)
-- =====================================================================

drop function if exists public.admin_send_shop_report(int);
create or replace function public.admin_send_shop_report(p_shop_id int, p_period text default 'last_week')
returns void language plpgsql security definer set search_path = public as $$
begin
  if not public.is_admin() then raise exception 'forbidden'; end if;
  if p_period not in ('last_week', 'last_month', 'last_30') then p_period := 'last_week'; end if;
  perform public.call_bot(jsonb_build_object('type', 'shop_reports', 'shop_id', p_shop_id, 'period', p_period));
end $$;
revoke execute on function public.admin_send_shop_report(int, text) from public, anon;
grant execute on function public.admin_send_shop_report(int, text) to authenticated;

do $$
begin
  perform cron.unschedule('vm-shop-reports-weekly');
exception when others then null;
end $$;
select cron.schedule('vm-shop-reports-weekly', '10 7 * * 1',
  $$select public.call_bot('{"type":"shop_reports","period":"last_week"}'::jsonb)$$);
