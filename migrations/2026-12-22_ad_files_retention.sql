-- 2026-12-22_ad_files_retention.sql
-- ------------------------------------------------------------------------------
-- מחיקה אוטומטית של קבצי מודעות ישנים (חיסכון באחסון + צמצום מידע).
--
-- מה נמחק (רק כשההגדרה הופעלה, ראו למטה):
--   1. קבצי מודעות (ad_files) שכל המודעות שמשתמשות בהם פורסמו בגיליון
--      שתאריך החלוקה שלו עבר לפני יותר מ-N ימים.
--   2. (בנפרד) "מפרסמים פוטנציאליים": כל מפרסם שנכנס לרשימה לפני יותר מ-M
--      ימים נמחק לגמרי, עם צילום המודעה שלו. מפרסם שכבר הועבר ללידים, או
--      שהמערכת סיננה (אזור רחוק, בלי פרטי קשר וכו'), נמחק מיד (הליד עצמו
--      נשאר). מפרסם שסומן "לא רלוונטי" נשאר כרשומה קטנה (שם, טלפון, תחום) בלי
--      הצילום, כדי שהסריקה הבאה לא תחזיר אותו וכדי שהמערכת תלמד ממנו.
--      צילומים יתומים ישנים נמחקים גם הם.
--
-- מה לעולם לא נמחק:
--   • קובץ של מודעה קבועה (recurring_ads.storage_path).
--   • קובץ שמודעה אחת לפחות שמשתמשת בו עוד לא שובצה לגיליון, או ששובצה
--     לגיליון מ-N הימים האחרונים או לגיליון עתידי.
--   • ארכיון הגיליונות (issues-archive) — ממנו נחתכים הגזירים.
--   • תמונות מודעות לוח, קבצי לקוח, צ'אט צוות וכל מה שלא נמצא ב-ad_files.
--
-- איך זה עובד:
--   הפונקציה כאן רק מחזירה את רשימת הקבצים. המחיקה עצמה נעשית בפונקציית
--   השרת ad-files-cleanup דרך Storage API (מחיקה ב-SQL על storage.objects
--   משאירה את הקובץ עצמו באחסון).
--
-- הגדרות (settings), כבויות כברירת מחדל:
--   ad_files_retention_days         ימים אחרי החלוקה (ריק / 0 = כבוי)
--   prospects_retention_days        ימים מהכניסה לרשימה (ריק / 0 = כבוי)
--   prospect_exclude_fields         תחומים נוספים לסינון בסריקה (שורה לכל תחום)
--   prospect_keep_fields            תחומים שלא לסנן גם אם סומנו לא רלוונטי
--
-- בטוח להרצה חוזרת (idempotent). לא מוחק כלום בעצמו.
-- ------------------------------------------------------------------------------

insert into public.settings (key, value)
values ('ad_files_retention_days', ''), ('prospects_retention_days', ''),
       ('prospect_exclude_fields', ''), ('prospect_keep_fields', '')
on conflict (key) do nothing;

create or replace function public.ad_files_retention_candidates(p_ad_days int, p_prospect_days int)
returns table (kind text, path text, size_bytes bigint)
language sql
stable
security definer
set search_path = public, storage
as $$
  with ref as (
    -- כל שימוש בקובץ: הקובץ, והתאריך שבו המודעה הזאת "נגמרת"
    select f.storage_path as path,
           case when a.issue_id is null then null else i.publish_date end as done_on,
           (a.issue_id is not null and i.publish_date is not null) as has_date
    from public.ad_files f
    join public.ads a on a.id = f.ad_id
    left join public.issues i on i.id = a.issue_id
    where f.storage_path is not null and f.storage_path <> ''
  ),
  ad_paths as (
    select path
    from ref
    group by path
    -- כל המודעות שמשתמשות בקובץ פורסמו, וכולן לפני יותר מ-N ימים
    having bool_and(has_date)
       and max(done_on) < current_date - p_ad_days
  ),
  keep as (
    select storage_path as path from public.recurring_ads where storage_path is not null
    union
    select image_path from public.classified_ads where image_path is not null
  )
  select 'ad'::text, o.name, coalesce((o.metadata->>'size')::bigint, 0)
  from storage.objects o
  join ad_paths p on p.path = o.name
  where o.bucket_id = 'ad-files'
    and coalesce(p_ad_days, 0) > 0
    and o.name not in (select path from keep)
    -- גם קובץ שמשויך למודעה שלא ב-ad_files (למשל מודעה בלי שורת קובץ) — נשמר
    and not exists (
      select 1 from public.ad_files f2
      join public.ads a2 on a2.id = f2.ad_id
      left join public.issues i2 on i2.id = a2.issue_id
      where f2.storage_path = o.name
        and (a2.issue_id is null or i2.publish_date is null or i2.publish_date >= current_date - p_ad_days)
    )
  union all
  -- צילומים של מפרסמים פוטנציאליים שנמחקים, וצילומים יתומים ישנים
  select 'prospect_image'::text, o.name, coalesce((o.metadata->>'size')::bigint, 0)
  from storage.objects o
  where o.bucket_id = 'ad-files'
    and coalesce(p_prospect_days, 0) > 0
    and o.name like 'prospects/%'
    and (
      exists (select 1 from public.prospects p
              where p.image_path = o.name
                and (p.status in ('converted', 'filtered', 'rejected') or p.created_at < now() - make_interval(days => p_prospect_days)))
      or (o.created_at < now() - make_interval(days => p_prospect_days)
          and not exists (select 1 from public.prospects p where p.image_path = o.name))
    )
  union all
  -- שורות המפרסמים עצמן (path = המזהה)
  select 'prospect_row'::text, p.id::text, 0::bigint
  from public.prospects p
  where coalesce(p_prospect_days, 0) > 0
    and p.status <> 'rejected'   -- "לא רלוונטי" נשאר כרשומה קטנה בלי צילום, כדי שלא יחזור בסריקה
    and (p.status in ('converted', 'filtered') or p.created_at < now() - make_interval(days => p_prospect_days))
$$;

-- רק פונקציית השרת (service role) קוראת לרשימה — לא דפדפן, לא anon
revoke all on function public.ad_files_retention_candidates(int, int) from public, anon, authenticated;
grant execute on function public.ad_files_retention_candidates(int, int) to service_role;
