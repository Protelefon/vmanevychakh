-- =====================================================================
--  УМаневичах — сповіщення в Telegram обов'язкові, поки є активні оголошення
--  Запускається після 012. Можна запускати повторно.
--  Покупець пише продавцю — продавець має про це дізнатися. Тому вимкнути
--  сповіщення можна лише тоді, коли активних оголошень немає.
-- =====================================================================

create or replace function public.has_active_listings(p_user uuid)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.listings where user_id = p_user and status = 'active')
$$;
revoke execute on function public.has_active_listings(uuid) from public, anon, authenticated;

create or replace function public.set_notify_telegram(p_on boolean)
returns void language plpgsql security definer set search_path = public as $$
begin
  if not p_on and public.has_active_listings(auth.uid()) then
    raise exception 'NOTIFY_REQUIRED' using hint = 'Поки є активні оголошення, сповіщення вимкнути не можна';
  end if;
  update public.profiles set notify_telegram = p_on where id = auth.uid();
end $$;

-- Оголошення стало активним — сповіщення вмикаються автоматично
create or replace function public.listings_force_notify()
returns trigger language plpgsql security definer set search_path = public as $$
begin
  update public.profiles set notify_telegram = true
   where id = new.user_id and notify_telegram is distinct from true;
  return new;
end $$;
drop trigger if exists listings_force_notify on public.listings;
create trigger listings_force_notify
  after insert or update of status on public.listings
  for each row when (new.status = 'active')
  execute function public.listings_force_notify();

update public.profiles p set notify_telegram = true
 where notify_telegram is distinct from true and public.has_active_listings(p.id);

-- «Моє»: чи є активні оголошення (разом із товарами магазину)
create or replace function public.my_settings()
returns json language sql stable security definer set search_path = public as $$
  select json_build_object(
    'telegram_connected', p.telegram_id is not null,
    'notify_telegram',    p.notify_telegram,
    'notify_locked',      public.has_active_listings(p.id),
    'max_active',         coalesce(p.max_active_listings, 30),
    'active_count',       (select count(*) from public.listings l
                           where l.user_id = p.id and l.status = 'active' and l.shop_id is null)
  )
  from public.profiles p where p.id = auth.uid()
$$;
