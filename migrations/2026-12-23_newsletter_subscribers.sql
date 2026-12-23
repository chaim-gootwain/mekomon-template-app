-- ============================================================
-- מיגרציה: תפוצת הגיליון לקוראים (מנויי מייל) דרך Amazon SES
-- ------------------------------------------------------------
-- נפרד מ"דיוור הגליון" הישן (send-issue, ג'ימייל, ללקוחות ומפרסמים):
-- כאן רשימת קוראים משלה, שליחה שבועית בכפתור והסרה בלחיצה אחת.
--
-- newsletter_subscribers — המנויים (מייל, שם, סטטוס, טוקן הסרה)
-- newsletter_sends       — יומן שליחה: שורה אחת לכל (גיליון × מנוי).
--                          המפתח הייחודי מונע שליחה כפולה, וגם מאפשר
--                          להמשיך שליחה שנקטעה מאותה נקודה.
--
-- השליחה עצמה בפונקציית newsletter-send, וההסרה בפונקציה הציבורית
-- newsletter-public. שתיהן כותבות עם service role.
--
-- רק מוסיף, לא מוחק. בטוח להרצה חוזרת (idempotent). להריץ בכל מופע.
-- ============================================================

create extension if not exists pgcrypto;

create table if not exists public.newsletter_subscribers (
  id               bigserial primary key,
  email            text not null,
  name             text,
  status           text not null default 'active',   -- active | unsubscribed | bounced
  unsub_token      uuid not null default gen_random_uuid(),
  source           text,                               -- import | manual | ...
  notes            text,
  created_at       timestamptz not null default now(),
  unsubscribed_at  timestamptz
);
create unique index if not exists newsletter_subscribers_email_uq
  on public.newsletter_subscribers (lower(email));
create unique index if not exists newsletter_subscribers_token_uq
  on public.newsletter_subscribers (unsub_token);
create index if not exists newsletter_subscribers_status_idx
  on public.newsletter_subscribers (status);

alter table public.newsletter_subscribers enable row level security;
drop policy if exists newsletter_subscribers_admin on public.newsletter_subscribers;
create policy newsletter_subscribers_admin on public.newsletter_subscribers
  for all to authenticated
  using (public.my_role() = 'admin')
  with check (public.my_role() = 'admin');
grant select, insert, update, delete on public.newsletter_subscribers to authenticated;
grant all on public.newsletter_subscribers to service_role;
grant usage, select on sequence public.newsletter_subscribers_id_seq to authenticated, service_role;

create table if not exists public.newsletter_sends (
  id             bigserial primary key,
  issue_id       bigint not null,
  subscriber_id  bigint not null references public.newsletter_subscribers(id) on delete cascade,
  email          text not null,
  status         text not null default 'pending',   -- pending | sent | failed
  error          text,
  message_id     text,
  created_at     timestamptz not null default now(),
  sent_at        timestamptz
);
create unique index if not exists newsletter_sends_issue_sub_uq
  on public.newsletter_sends (issue_id, subscriber_id);
create index if not exists newsletter_sends_issue_idx
  on public.newsletter_sends (issue_id, status);

alter table public.newsletter_sends enable row level security;
drop policy if exists newsletter_sends_admin_read on public.newsletter_sends;
create policy newsletter_sends_admin_read on public.newsletter_sends
  for select to authenticated
  using (public.my_role() = 'admin');
grant select on public.newsletter_sends to authenticated;
grant all on public.newsletter_sends to service_role;
grant usage, select on sequence public.newsletter_sends_id_seq to service_role;

comment on table public.newsletter_subscribers is 'מנויי הגיליון במייל (קוראים) — נשלח דרך Amazon SES';
comment on table public.newsletter_sends is 'יומן שליחת הגיליון למנויים — שורה לכל גיליון × מנוי';

-- הגדרות ברירת מחדל (לא דורס ערך קיים). המתג הראשי כבוי.
insert into public.settings (key, value) values
  ('newsletter_enabled', '0'),
  ('newsletter_from_email', ''),
  ('newsletter_from_name', ''),
  ('newsletter_reply_to', ''),
  ('newsletter_subject', ''),
  ('newsletter_intro', '')
  on conflict (key) do nothing;

-- מעקב קליקים: מתי המנוי פתח את הגיליון מהקישור במייל (פעם ראשונה)
alter table public.newsletter_sends
  add column if not exists clicked_at timestamptz;
