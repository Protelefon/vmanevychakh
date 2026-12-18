-- =====================================================================
--  ВМаневичах — писати в чат можна лише з номером, підтвердженим через Telegram
--  (щоб кожен, хто пише, отримував сповіщення про відповідь).
--  Запускається після 003. Можна запускати повторно.
-- =====================================================================

alter policy "conversations insert" on public.conversations
  with check (
    buyer_id = auth.uid()
    and not public.is_banned()
    and public.is_phone_verified()
    and seller_id = (select l.user_id from public.listings l
                     where l.id = listing_id and l.status = 'active')
  );

alter policy "messages insert" on public.messages
  with check (sender_id = auth.uid() and not public.is_banned()
              and public.is_phone_verified()
              and public.is_participant(conversation_id));
