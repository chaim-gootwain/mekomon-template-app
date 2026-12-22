-- 2026-12-22_privacy_retention_schedule.sql
-- ------------------------------------------------------------------------------
-- הרצה אוטומטית חודשית של המחיקה מ-2026-12-22_privacy_retention.sql.
-- להריץ רק אחרי:
--   1. שהרצתם את 2026-12-22_privacy_retention.sql,
--   2. ובדקתם ש- select * from public.privacy_retention_preview(); מראה רק מה שצריך להימחק.
-- רץ ב-1 לכל חודש ב-03:00 (UTC). דורש את התוסף pg_cron (Database → Extensions).
-- לביטול: select cron.unschedule('privacy-retention');
-- Idempotent — בטוח להרצה חוזרת.
-- ------------------------------------------------------------------------------
create extension if not exists pg_cron;

do $mig$ begin
  if exists (select 1 from cron.job where jobname = 'privacy-retention') then
    perform cron.unschedule('privacy-retention');
  end if;
  perform cron.schedule('privacy-retention', '0 3 1 * *', 'select public.privacy_retention_purge(true)');
end $mig$;

select jobname, schedule, active from cron.job where jobname = 'privacy-retention';
