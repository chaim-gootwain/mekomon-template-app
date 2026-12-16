-- ============================================================
-- מיגרציה: כתובת מייל נפרדת לתזכורת השבועית (16.12.2026)
-- ------------------------------------------------------------
-- weekly_reminder_email: אם הוזנה, התזכורת השבועית נשלחת אליה
-- במקום לאימייל הרגיל של הלקוח. ריק = האימייל הרגיל.
-- כתובת הלקוח הרגילה לא משתנה.
--
-- הרצה: Supabase Dashboard → SQL Editor → הדבק והרץ, בכל מופע
-- בנפרד, אחרי 2026-12-15_weekly_reminders.sql. בטוח להרצה חוזרת.
-- ============================================================

alter table public.customers
  add column if not exists weekly_reminder_email text;

-- טבלת customers מוגנת בהרשאות לפי עמודה — עמודה חדשה צריכה grant select,
-- אחרת דף הלקוחות נופל ב-"permission denied for table customers".
grant select (weekly_reminder_email) on public.customers to authenticated;

comment on column public.customers.weekly_reminder_email
  is 'כתובת לתזכורת השבועית בלבד; ריק = האימייל הרגיל של הלקוח';
