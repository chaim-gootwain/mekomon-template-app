-- ============================================================
-- link_ad_charge_to_doc — שיוך חיוב מודעה כפול לחשבונית קיימת (21.12.2026)
-- ------------------------------------------------------------
-- מקרה: הופק חשבון עסקה/חשבונית על גיליון, ואחר כך המודעה פורסמה ונוצר
-- לה חיוב נפרד (on_ad_published) ⇒ חוב כפול. השיוך מבטל את החיוב הנפרד
-- ומסמן את המודעה "חויבה" — החוב נשאר רק על החשבונית.
--
-- עד עכשיו רק מנהל יכול היה (לסוכן אין עדכון ב-charges — zz_sales_charges).
-- הפונקציה מאפשרת גם לסוכן — רק ללקוחות שלו — ובודקת בעצמה:
--   • חיוב מודעה פתוח (pending/overdue), סכום חיובי, בלי תשלומים
--   • המסמך קיים, פעיל (issued), של אותו לקוח, חשבון עסקה/חשבונית מס/מס-קבלה
-- security definer (עוקף RLS) — לכן כל הבדיקות כאן.
-- הרצה: SQL Editor / Run migration, בכל מופע. בטוח להרצה חוזרת.
-- ============================================================

create or replace function public.link_ad_charge_to_doc(p_charge_id bigint, p_doc_number text)
returns jsonb
language plpgsql
security definer
set search_path = public
as $fn$
declare
  ch public.charges;
  v_agent bigint;
  v_doc_ok boolean;
begin
  select * into ch from public.charges where id = p_charge_id;
  if not found then raise exception 'החיוב לא נמצא'; end if;

  -- הרשאה: מנהל, או סוכן — רק ללקוח שמשויך אליו
  select agent_id into v_agent from public.customers where id = ch.customer_id;
  if not (public.emu_is_admin()
          or (coalesce(public.my_role(), '') = 'sales' and v_agent is not null and v_agent = public.my_agent_id())) then
    raise exception 'אין הרשאה ללקוח הזה';
  end if;

  if ch.ad_id is null then raise exception 'זה לא חיוב של מודעה'; end if;
  if ch.status not in ('pending', 'overdue') then raise exception 'החיוב כבר לא פתוח'; end if;
  if not (ch.amount > 0) then raise exception 'סכום החיוב לא תקין'; end if;
  if exists (select 1 from public.payments where charge_id = ch.id) then
    raise exception 'לחיוב נרשמו תשלומים — טפל דרך זיכוי';
  end if;

  select exists (
    select 1 from public.documents d
    where d.customer_id = ch.customer_id
      and d.doc_number::text = p_doc_number
      and d.status = 'issued'
      and d.doc_kind in ('proforma', 'tax_invoice', 'invoice_receipt')
  ) into v_doc_ok;
  if not v_doc_ok then raise exception 'המסמך % לא נמצא כפעיל אצל הלקוח הזה', p_doc_number; end if;

  update public.charges
     set status = 'cancelled',
         notes = trim(coalesce(notes, '') || ' · הוחלף בחשבונית ' || p_doc_number || ' (שיוך כפילות)')
   where id = ch.id;

  update public.ads set deal_stage = 'invoiced'
   where id = ch.ad_id and coalesce(deal_stage, '') <> 'paid';

  return jsonb_build_object('ok', true, 'charge_id', ch.id, 'ad_id', ch.ad_id, 'doc_number', p_doc_number);
end;
$fn$;

revoke all on function public.link_ad_charge_to_doc(bigint, text) from public;
grant execute on function public.link_ad_charge_to_doc(bigint, text) to authenticated;
