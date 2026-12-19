-- =====================================================================
--  УМаневичах — власник магазину сам додає й редагує свої товари
--  Запускається після 014. Можна запускати повторно.
--  • магазин без автосинхронізації (товари з таблиці чи вручну): власник
--    додає товари у свій магазин і редагує їх як звичайні оголошення
--  • товари, що приходять автоматично з сайту магазину (external_id), і далі
--    змінюються лише на сайті магазину — інакше синхронізація їх перезапише
--  • my_shops() повідомляє кабінету, чи магазин синхронізується
-- =====================================================================

create or replace function public.can_add_to_shop(p_shop int)
returns boolean language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.shops
                  where id = p_shop and owner_id = auth.uid() and is_active and feed_url is null)
$$;
grant execute on function public.can_add_to_shop(int) to authenticated;

create or replace function public.listings_guard()
returns trigger language plpgsql set search_path = public as $$
declare
  is_client  boolean := current_user in ('anon','authenticated');
  privileged boolean := public.is_admin();
  lim        int;
  cnt        int;
  p          text;
begin
  if is_client then
    if tg_op = 'INSERT' then
      -- власник магазину (без автосинхронізації) може додавати товари у свій магазин
      if new.shop_id is not null and not public.can_add_to_shop(new.shop_id) then new.shop_id := null; end if;
      new.external_id := null; new.stock := null;
    else
      new.shop_id := old.shop_id; new.external_id := old.external_id; new.stock := old.stock;
    end if;
  end if;

  if tg_op = 'INSERT' then
    if is_client or new.expires_at is null then
      new.expires_at := now() + interval '60 days';
    end if;
    if is_client then new.expiry_notified_at := null; end if;
  elsif is_client then
    new.expires_at         := old.expires_at;
    new.expiry_notified_at := old.expiry_notified_at;
    if old.status = 'expired' and new.status = 'active' then
      new.status := 'expired';
    end if;
  end if;

  if tg_op = 'UPDATE' and new.status = 'active' and old.status <> 'active' and new.expires_at < now() then
    new.expires_at := now() + interval '60 days';
    new.expiry_notified_at := null;
  end if;

  if is_client and not privileged then
    foreach p in array coalesce(new.photos, '{}') loop
      if new.shop_id is not null and p like 'https://%' then
        continue;
      end if;
      if split_part(p, '/', 1) <> new.user_id::text then
        raise exception 'BAD_PHOTO_PATH' using hint = 'Фото має бути завантажене з вашого акаунта';
      end if;
    end loop;
  end if;

  if privileged or not is_client or new.status <> 'active' or new.shop_id is not null then
    return new;
  end if;

  if tg_op = 'INSERT' or old.status <> 'active' then
    lim := public.listing_limit_for(new.user_id);
    select count(*) into cnt from public.listings
      where user_id = new.user_id and status = 'active' and shop_id is null and id <> coalesce(new.id, -1);
    if cnt >= lim then
      raise exception 'LIMIT_ACTIVE:%', lim
        using hint = 'Досягнуто ліміт активних оголошень';
    end if;
  end if;

  if tg_op = 'INSERT' or old.status <> 'active' or public.norm_title(old.title) <> public.norm_title(new.title) then
    if exists (
      select 1 from public.listings
      where user_id = new.user_id and status in ('active','hidden') and shop_id is null
        and id <> coalesce(new.id, -1)
        and public.norm_title(title) = public.norm_title(new.title)
    ) then
      raise exception 'DUPLICATE_LISTING' using hint = 'У вас уже є оголошення з такою назвою';
    end if;
  end if;

  return new;
end $$;

drop function if exists public.my_shops(int);
create or replace function public.my_shops(p_days int default 30)
returns table (id int, slug text, name text, address text, phone text, hours text,
               is_active boolean, last_sync_at timestamptz, synced boolean,
               views bigint, contacts bigint, active bigint)
language sql stable security definer set search_path = public as $$
  select s.id, s.slug, s.name, s.address, s.phone, s.hours, s.is_active, s.last_sync_at, s.feed_url is not null,
         (select count(*) from public.listing_events e
           where e.shop_id = s.id and e.kind = 'view' and e.created_at > now() - make_interval(days => greatest(p_days, 1))),
         (select count(*) from public.listing_events e
           where e.shop_id = s.id and e.kind = 'phone' and e.created_at > now() - make_interval(days => greatest(p_days, 1)))
         + (select count(*) from public.conversations c join public.listings l on l.id = c.listing_id
             where l.shop_id = s.id and c.created_at > now() - make_interval(days => greatest(p_days, 1))),
         (select count(*) from public.listings l where l.shop_id = s.id and l.status = 'active')
    from public.shops s
   where s.owner_id = auth.uid()
   order by s.id
$$;
revoke execute on function public.my_shops(int) from public, anon;
grant execute on function public.my_shops(int) to authenticated;
