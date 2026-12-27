-- ============================================================
-- מיגרציה: מיילים בשיחות עם לקוחות (לצד הוואטסאפ) — 27.12.2026
-- ------------------------------------------------------------
-- אותה טבלת שיחות (whatsapp_messages) מחזיקה גם מיילים, עם channel='email'.
-- כל לקוח/ליד = שיחה אחת רציפה בכל ערוץ.
--   עמודות חדשות: channel, subject, from_email, to_email,
--                 email_message_id (מזהה Gmail — מונע כפילויות),
--                 email_rfc_id (Message-ID — לתשובה באותו שרשור), email_thread_id.
--   conv_match_email(text): התאמת כתובת מייל ללקוח/ליד (שרת בלבד).
--   הגדרות: conv_email_enabled (מתג, כבוי), conv_email_mailbox (נשמר אוטומטית
--           מהסקריפט שמעביר את המיילים — כתובת ה"השב אל" של מיילים מהשיחה).
-- אידמפוטנטי — אפשר להריץ שוב.
-- ============================================================

alter table public.whatsapp_messages add column if not exists channel          text not null default 'whatsapp';
alter table public.whatsapp_messages add column if not exists subject          text;
alter table public.whatsapp_messages add column if not exists from_email       text;
alter table public.whatsapp_messages add column if not exists to_email         text;
alter table public.whatsapp_messages add column if not exists email_message_id text;
alter table public.whatsapp_messages add column if not exists email_rfc_id     text;
alter table public.whatsapp_messages add column if not exists email_thread_id  text;

create unique index if not exists whatsapp_messages_email_msgid_uq
  on public.whatsapp_messages (email_message_id) where email_message_id is not null;
create index if not exists whatsapp_messages_channel_sent_idx
  on public.whatsapp_messages (channel, sent_at desc);

insert into public.settings (key, value) values ('conv_email_enabled', '0') on conflict (key) do nothing;

create or replace function public.conv_match_email(p_email text)
returns table (entity text, id bigint, agent_id bigint)
language sql stable security definer set search_path = public as $$
  with d as (select lower(trim(coalesce(p_email, ''))) as e)
  select 'customer', c.id, c.agent_id from public.customers c, d
   where d.e like '%@%' and lower(trim(coalesce(c.email, ''))) = d.e
  union all
  select 'lead', l.id, l.agent_id from public.leads l, d
   where d.e like '%@%' and lower(trim(coalesce(l.email, ''))) = d.e
$$;
revoke all on function public.conv_match_email(text) from public, anon, authenticated;
grant execute on function public.conv_match_email(text) to service_role;

-- בדיקה
select 'whatsapp_messages.channel' as item, exists (select 1 from information_schema.columns where table_schema='public' and table_name='whatsapp_messages' and column_name='channel') as ok
union all
select 'conv_match_email', exists (select 1 from pg_proc where proname = 'conv_match_email');
