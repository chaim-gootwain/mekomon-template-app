-- ============================================================
-- 2026-12-07_invoice_approval.sql  (idempotent)
-- ------------------------------------------------------------
-- אישור מנהל לחשבוניות של סוכן: חשבון עסקה / חשבונית מס שסוכן מבקש
-- להפיק נשמרים ב-invoice_requests בסטטוס 'pending_approval', והמנהל
-- מאשר (מופק מהחשבון שלו — כולל רישום החוב) או דוחה ('rejected').
-- התוספת: שני ערכי סטטוס חדשים באילוץ. בלי שינוי בנתונים ובהרשאות.
-- ============================================================

alter table public.invoice_requests drop constraint if exists invoice_requests_status_check;
alter table public.invoice_requests add constraint invoice_requests_status_check
  check (status in ('draft','issued','cancelled','error','pending_approval','rejected'));
