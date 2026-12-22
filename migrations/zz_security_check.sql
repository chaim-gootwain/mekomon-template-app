-- zz_security_check.sql — בדיקת אבטחה ופרטיות למופע (קריאה בלבד, לא משנה כלום)
-- ------------------------------------------------------------------------------
-- למה: מיגרציות לא מסונכרנות אוטומטית ומורצות ידנית בכל מופע, ולכן אין דרך
-- לדעת מהקוד אם כל תיקוני האבטחה באמת רצו. הקובץ הזה בודק את המסד החי.
--
-- הרצה: Supabase Dashboard → SQL Editor → הדבק והרץ. כל שורה צריכה להחזיר
-- ok = true. שורה עם ok = false — עמודת fix אומרת איזה קובץ להריץ.
-- להריץ: אחרי הקמת מופע חדש, אחרי כל מיגרציה, ולפחות פעם ברבעון.
--
-- לא נבדק כאן (לבדוק ידנית בדשבורד):
--   • Authentication → "Allow new users to sign up" כבוי.
--   • Authentication → URL Configuration: Site URL = כתובת ה-Netlify של המופע.
-- ------------------------------------------------------------------------------

with checks as (

  -- 1. RLS מופעל על כל טבלה ב-public
  select 10 as ord, 'RLS מופעל: ' || c.relname as item, c.relrowsecurity as ok,
         'alter table public.' || quote_ident(c.relname) || ' enable row level security;' as fix
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r'

  union all
  -- 2. רק צוות פעיל ומאושר (לא pending / מושבת) רואה נתונים
  select 20, 'צוות בלבד: ' || c.relname,
         exists (select 1 from pg_policy p where p.polrelid = c.oid and p.polname = 'zz_staff_only'),
         '2026-12-22_staff_only_rls.sql'
  from pg_class c join pg_namespace n on n.oid = c.relnamespace
  where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity

  union all
  -- 3. משתמש לא יכול להעלות לעצמו הרשאות
  select 30, 'שומר תפקידים ב-profiles',
         exists (select 1 from pg_trigger t where t.tgname = 'trg_profiles_role_guard' and not t.tgisinternal),
         '2026-09-08_profiles_role_guard.sql'

  union all
  -- 4. קבצי לקוחות וארכיון — צוות פעיל בלבד
  select 40, 'קבצים (storage) לצוות בלבד',
         exists (select 1 from pg_policies where schemaname = 'storage' and tablename = 'objects'
                 and policyname = 'files_select' and qual like '%emu_active_staff%'),
         '2026-09-07_server_side_authz.sql'

  union all
  -- 5. טוקן הפורטל של לקוח לא נקרא בשאילתה ישירה
  select 50, 'portal_token מוסתר',
         not has_column_privilege('authenticated', 'public.customers', 'portal_token', 'SELECT'),
         '2026-11-05_portal_token_column_security.sql'
  where to_regclass('public.customers') is not null
    and exists (select 1 from information_schema.columns
                where table_schema = 'public' and table_name = 'customers' and column_name = 'portal_token')

  union all
  -- 6. גולש לא מחובר לא מפעיל פונקציות פנימיות
  select 60, 'חסום ל-anon: ' || p.proname,
         not has_function_privilege('anon', p.oid, 'execute'),
         '2026-10-13_lockdown_anon_rpcs.sql'
  from pg_proc p
  where p.pronamespace = 'public'::regnamespace
    and p.proname in ('approve_attendance_request','check_duplicate_phone','claim_lead','clock_in','clock_out',
      'convert_lead','customers_matching_words','delete_customer','delete_lead','generate_issues',
      'generate_recurring_expenses','lead_customer_duplicates','merge_customers','prospect_match',
      'reset_portal_token','resolve_commission_pct','route_ad','get_setting','emu_is_staff')

  union all
  -- 7. פרטי מפרסמי הלוח (שם, טלפון) — צוות בלבד
  select 70, 'מודעות לוח לצוות בלבד',
         exists (select 1 from pg_policy p where p.polrelid = to_regclass('public.classified_ads')
                 and p.polname = 'zz_staff_classified_select'),
         '2026-10-13_lockdown_anon_rpcs.sql'
  where to_regclass('public.classified_ads') is not null

  union all
  -- 8. יומן הביקורת לא שומר טוקנים וחתימות
  select 80, 'יומן ביקורת בלי טוקנים וחתימות',
         pg_get_functiondef(to_regprocedure('public.audit_track()')) like '%signature_data%',
         '2026-09-08_audit_skip_sensitive.sql'
  where to_regprocedure('public.audit_track()') is not null

  union all
  -- 9. מחיקה אוטומטית של מידע ישן (חצי שנה בלי פעילות)
  select 90, 'פונקציית מחיקת מידע ישן',
         to_regprocedure('public.privacy_retention_purge(boolean)') is not null,
         '2026-12-22_privacy_retention.sql'

  union all
  -- 10. רשימת קבצי המודעות למחיקה — רק לפונקציית השרת, לא למשתמשים
  select 100, 'רשימת קבצים למחיקה חסומה למשתמשים',
         not has_function_privilege('authenticated', 'public.ad_files_retention_candidates(int, int)', 'execute'),
         '2026-12-22_ad_files_retention.sql'
  where to_regprocedure('public.ad_files_retention_candidates(int, int)') is not null
)
select item, ok, case when ok then '' else fix end as fix
from checks
order by ok, ord, item;
