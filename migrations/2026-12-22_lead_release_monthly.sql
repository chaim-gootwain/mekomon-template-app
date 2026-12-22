-- 2026-12-22_lead_release_monthly.sql
-- ------------------------------------------------------------------------------
-- שחרור לידים לסוכן אחר / למאגר: פעם בחודש במקום כל לילה (חיים, 22.12.2026).
-- רץ ב-1 לחודש ב-04:30 (שעון ישראל, 02:30 UTC). אם ה-1 חל בשבת — ביום ראשון ה-2.
-- תקופת חוסר הפעילות (lead_release_days) והמתג (lead_release_enabled) לא משתנים.
-- בטוח להרצה חוזרת (idempotent).
-- ------------------------------------------------------------------------------
do $mig$
begin
  begin
    perform cron.unschedule('lead-release-daily');
  exception when others then
    null; -- לא קיים — בסדר
  end;
  begin
    perform cron.unschedule('lead-release-monthly');
  exception when others then
    null;
  end;
  perform cron.schedule('lead-release-monthly', '30 2 1,2 * *', $job$
    select public.lead_release_stale()
    where (extract(day from (now() at time zone 'Asia/Jerusalem')::date) = 1
           and extract(dow from (now() at time zone 'Asia/Jerusalem')::date) <> 6)
       or (extract(day from (now() at time zone 'Asia/Jerusalem')::date) = 2
           and extract(dow from (now() at time zone 'Asia/Jerusalem')::date) = 0);
  $job$);
  raise notice 'תוזמן ג''וב: lead-release-monthly (פעם בחודש).';
exception when others then
  raise notice 'תזמון pg_cron נכשל (%). חלופה: Dashboard → Integrations → Cron.', sqlerrm;
end $mig$;
