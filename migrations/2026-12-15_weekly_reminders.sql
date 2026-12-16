-- ============================================================
-- מיגרציה: מייל תזכורת שבועי אוטומטי ללקוח (15.12.2026)
-- ------------------------------------------------------------
-- לקוח שסומן "תזכורת שבועית במייל" מקבל פעם בשבוע, ביום ובשעה
-- שהוגדרו (ברירת מחדל: שלישי 20:00 שעון ישראל), מייל חם מתיבת
-- העיתון שמבקש עדכון לגבי המודעות של השבוע. השליחה דרך Edge
-- Function ‏weekly-reminders (קריאת cron פעם בשעה) ← send-email.
--
-- 1. עמודות על הלקוח:
--      weekly_reminder          מקבל תזכורת שבועית (כבוי כברירת מחדל)
--      weekly_reminder_slot     יום ושעה ללקוח הזה, למשל "שלישי 20:00"
--                               (ריק = ברירת המחדל של המופע)
--      weekly_reminder_last_at  מתי נשלחה התזכורת האחרונה (הגנת כפל)
-- 2. הגדרות פר-מופע (settings). המתג הראשי כבוי כברירת מחדל —
--    שום מייל לא יוצא עד שמדליקים אותו בהגדרות.
--
-- הרצה: Supabase Dashboard → SQL Editor → הדבק והרץ את כל הקובץ,
-- בכל מופע בנפרד. בטוח להרצה חוזרת (idempotent).
-- ============================================================

alter table public.customers
  add column if not exists weekly_reminder boolean not null default false,
  add column if not exists weekly_reminder_slot text,
  add column if not exists weekly_reminder_last_at timestamptz;

comment on column public.customers.weekly_reminder
  is 'מקבל מייל תזכורת שבועי אוטומטי (עדכון לגבי המודעות של השבוע)';
comment on column public.customers.weekly_reminder_slot
  is 'יום ושעה לתזכורת ללקוח הזה, למשל "שלישי 20:00"; ריק = ברירת המחדל של המופע';
comment on column public.customers.weekly_reminder_last_at
  is 'מתי נשלחה התזכורת השבועית האחרונה (מנוהל אוטומטית)';

-- טבלת customers מוגנת בהרשאות לפי עמודה (2026-11-05_portal_token_column_security):
-- עמודה חדשה לא קריאה עד שמעניקים עליה select. בלי זה דף הלקוחות נופל
-- ב-"permission denied for table customers".
grant select (weekly_reminder, weekly_reminder_slot, weekly_reminder_last_at) on public.customers to authenticated;

create index if not exists customers_weekly_reminder_idx
  on public.customers (weekly_reminder) where weekly_reminder;

insert into public.settings (key, value) values
  ('weekly_reminder_enabled', '0'),
  ('weekly_reminder_time', 'שלישי 20:00')
  on conflict (key) do nothing;
-- נוסח המייל (weekly_reminder_subject / weekly_reminder_body / weekly_reminder_sign)
-- לא נזרע כאן: כל עוד אין ערך, הפונקציה משתמשת בנוסח ברירת המחדל שבקוד.
-- עריכה בהגדרות → "מייל תזכורת שבועי ללקוח".
--
-- תזמון (פעם אחת בכל מופע): Dashboard → Integrations → Cron → Create job →
--   Supabase Edge Function ‏weekly-reminders, כל שעה ("0 * * * *"),
--   Authorization: Bearer <anon key>, כותרת x-cron-secret: <CRON_SECRET>
--   (אותו מנגנון של committee-digest ו-proof-reminders).
