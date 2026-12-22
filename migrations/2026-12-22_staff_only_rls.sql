-- 2026-12-22_staff_only_rls.sql
-- ------------------------------------------------------------------------------
-- הגנת פרטיות: רק איש צוות פעיל ומאושר רואה נתונים — אכיפה בשרת, לא רק במסך.
--
-- רקע: ההרשמה למערכת הייתה פתוחה. נרשם עצמאי מקבל role='pending' ונחסם רק
-- במסך ההמתנה. ההגנה על לקוחות, לידים, תשלומים וכו' הייתה תלויה במדיניות ה-RLS
-- הבסיסית של כל מופע (שלא נמצאת בריפו), והמדיניות המגבילה של אנשי מכירות
-- מעבירה כל תפקיד שאינו 'sales' — כולל 'pending'. אותו דבר למשתמש מושבת.
--
-- מה הקובץ עושה:
-- 1. פונקציית עזר emu_is_staff(): המשתמש המחובר פעיל ותפקידו אינו 'pending'.
-- 2. מדיניות מגבילה (RESTRICTIVE) zz_staff_only על כל טבלה ב-public שמופעל
--    עליה RLS, לתפקיד authenticated בלבד. מדיניות מגבילה רק מצמצמת: היא לא
--    פותחת שום דבר, ולא משנה הרשאות בין תפקידי הצוות (מכירות, גרפיקה וכו').
--    • anon (פורטל, אישור הגהה, חתימה, טופס הלוח) — לא מושפע.
--    • service_role ופונקציות SECURITY DEFINER — עוקפים RLS, לא מושפעים.
--    • profiles — נרשם ממתין/מושבת עדיין רואה ומעדכן את השורה של עצמו בלבד
--      (המסך צריך אותה כדי להציג "ממתין לאישור").
-- 3. בדיקה בסוף: כל השורות צריכות להחזיר ok = true.
--
-- צעד נלווה בדשבורד (לא ניתן ב-SQL): Authentication → Sign In / Providers →
-- לכבות "Allow new users to sign up". משתמשים חדשים נכנסים מעכשיו רק בהזמנה
-- (מסך ניהול משתמשים → הזמנה במייל), שממשיכה לעבוד גם כשההרשמה כבויה.
--
-- Idempotent — בטוח להרצה חוזרת. מיגרציות מוחרגות מהסנכרון האוטומטי:
-- להריץ ידנית ב-SQL Editor של כל מופע.
-- ------------------------------------------------------------------------------

create or replace function public.emu_is_staff()
returns boolean language sql stable security definer set search_path = public as $fn$
  select exists (
    select 1 from public.profiles p
    where p.id = auth.uid() and coalesce(p.active, false) and coalesce(p.role, 'pending') <> 'pending'
  )
$fn$;
revoke all on function public.emu_is_staff() from public, anon;
grant execute on function public.emu_is_staff() to authenticated, service_role;

do $mig$
declare
  r record;
begin
  for r in
    select c.relname as t
    from pg_class c
    join pg_namespace n on n.oid = c.relnamespace
    where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
  loop
    execute format('drop policy if exists zz_staff_only on public.%I', r.t);
    if r.t = 'profiles' then
      execute $p$create policy zz_staff_only on public.profiles
        as restrictive for all to authenticated
        using ( id = auth.uid() or public.emu_is_staff() )
        with check ( id = auth.uid() or public.emu_is_staff() )$p$;
    else
      execute format($p$create policy zz_staff_only on public.%I
        as restrictive for all to authenticated
        using ( public.emu_is_staff() )
        with check ( public.emu_is_staff() )$p$, r.t);
    end if;
  end loop;
end
$mig$;

-- בדיקה: כל טבלה עם RLS מכוסה במדיניות zz_staff_only
select c.relname as table_name,
       exists (select 1 from pg_policy p where p.polrelid = c.oid and p.polname = 'zz_staff_only') as ok
from pg_class c
join pg_namespace n on n.oid = c.relnamespace
where n.nspname = 'public' and c.relkind = 'r' and c.relrowsecurity
order by ok, table_name;
