-- 2026-12-01_proof_reminders.sql
-- ------------------------------------------------------------------------------
-- תזכורות ללקוח לאשר פרוף (Edge Function ‏proof-reminders, רץ פעם בשעה).
--   proof_ready_at          מתי הגרפיקאית סימנה "פרוף מוכן" (הסבב הנוכחי)
--   proof_reminders_sent    כמה תזכורות נשלחו בסבב הנוכחי
--   proof_last_reminder_at  מתי נשלחה התזכורת האחרונה
-- הכיבוי: settings.proof_reminders_enabled = '0'.
-- בטוח להרצה חוזרת (idempotent).
-- ------------------------------------------------------------------------------
alter table public.ads
  add column if not exists proof_ready_at timestamptz,
  add column if not exists proof_reminders_sent integer not null default 0,
  add column if not exists proof_last_reminder_at timestamptz;
