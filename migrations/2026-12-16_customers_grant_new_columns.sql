-- ============================================================
-- תיקון: "permission denied for table customers" בדף הלקוחות (16.12.2026)
-- ------------------------------------------------------------
-- טבלת customers מוגנת בהרשאות לפי עמודה (מאז 2026-11-05, כדי להסתיר
-- את portal_token). המיגרציות של התזכורת השבועית (15-16.12) הוסיפו עמודות
-- בלי להעניק עליהן select, ולכן כל שאילתה שקוראת אותן נכשלה.
-- הקובץ מעניק select על כל עמודות customers חוץ מ-portal_token.
--
-- הרצה: Supabase Dashboard → SQL Editor, בכל מופע. בטוח להרצה חוזרת.
-- ============================================================
do $grant$
declare cols text;
begin
  select string_agg(quote_ident(column_name), ', ' order by ordinal_position) into cols
  from information_schema.columns
  where table_schema = 'public' and table_name = 'customers' and column_name <> 'portal_token';
  execute format('grant select (%s) on public.customers to authenticated', cols);
end
$grant$;
