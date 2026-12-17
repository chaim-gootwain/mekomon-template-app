-- ============================================================
-- מיגרציה: הערה קבועה לחשבוניות של לקוח (17.12.2026)
-- ------------------------------------------------------------
-- invoice_comment: טקסט שיודפס בתחתית גוף כל מסמך שמופק ללקוח
-- ב-EZcount (חשבון עסקה, חשבונית מס, מס-קבלה, קבלה, זיכוי) —
-- למשל "עבור כיוון אלעד". מצורף אחרי ההערה של המסמך עצמו, אם יש.
-- ריק = בלי הערה קבועה.
--
-- הרצה: Supabase Dashboard → SQL Editor → הדבק והרץ, בכל מופע בנפרד.
-- בטוח להרצה חוזרת.
-- ============================================================

alter table public.customers
  add column if not exists invoice_comment text;

-- טבלת customers מוגנת בהרשאות לפי עמודה — עמודה חדשה צריכה grant select.
grant select (invoice_comment) on public.customers to authenticated;

comment on column public.customers.invoice_comment
  is 'הערה קבועה שמודפסת בתחתית כל מסמך EZcount של הלקוח; ריק = אין';
