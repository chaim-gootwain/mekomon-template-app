-- 2026-12-22_privacy_retention.sql
-- ------------------------------------------------------------------------------
-- מחיקה אוטומטית של מידע אישי שכבר לא צריך (הגנת פרטיות, תקנה 2 לתקנות אבטחת
-- המידע: לא להחזיק מידע מעבר לנדרש). החלטת חיים 22.12.2026: "אחרי חצי שנה
-- ללקוח לא פעיל".
--
-- מה נמחק, אחרי N חודשים בלי פעילות (ברירת מחדל 6, הגדרה privacy_retention_months):
--   1. ניתוחי שיחות והקלטות (call_analysis: תמלול, סיכום, קישור להקלטה) — רק
--      כשהשיחה ישנה מ-N חודשים, וגם הליד/הלקוח שלה לא היו פעילים N חודשים.
--   2. לידים שלא הפכו ללקוחות: סטטוס שאינו 'won', הטלפון לא תואם לקוח קיים, ואין
--      פעילות N חודשים (יצירה, תאריך מעקב, הערות, חיוגים, שינויים, שיחות). יחד
--      איתם נמחקים ההערות ורישומי יומן הביקורת של אותו ליד. ברישומי החיוג נמחקים
--      המספר והקישור לליד, והרישום עצמו נשאר לספירת הביצועים של הסוכנים.
-- מה לא נמחק לעולם: לקוחות, חשבוניות, קבלות, חיובים ותשלומים (חובת שמירה לפי
-- חוק המס), ומודעות.
-- הערה: קובץ השמע עצמו שמור אצל ספק הטלפוניה. כאן נמחק רק הקישור והתמלול.
--
-- שימוש (SQL Editor):
--   select * from public.privacy_retention_preview();   -- כמה יימחק, בלי למחוק
--   select * from public.privacy_retention_purge(true);  -- מחיקה בפועל
-- ההרצה האוטומטית החודשית מוגדרת בקובץ נפרד: 2026-12-22_privacy_retention_schedule.sql
-- (להריץ אותו רק אחרי שבדקתם את התצוגה המקדימה).
--
-- הקובץ בודק אילו טבלאות ועמודות קיימות במופע, ומשתמש רק בהן.
-- Idempotent — בטוח להרצה חוזרת. להריץ ידנית ב-SQL Editor של כל מופע.
-- ------------------------------------------------------------------------------

insert into public.settings (key, value)
select 'privacy_retention_months', '6'
where not exists (select 1 from public.settings where key = 'privacy_retention_months');

create or replace function public._ret_col(p_tbl text, p_col text)
returns boolean language sql stable set search_path = public as $fn$
  select exists (select 1 from information_schema.columns
                 where table_schema = 'public' and table_name = p_tbl and column_name = p_col)
$fn$;

-- בונה שאילתה שמחזירה: kind ('lead' / 'call'), id, last_activity
create or replace function public._ret_candidates_sql(p_cutoff timestamptz)
returns text language plpgsql stable set search_path = public as $fn$
declare
  lead_parts text[] := array[]::text[];
  cust_parts text[] := array[]::text[];
  lead_act  text;
  cust_act  text;
  call_time text;
  q         text;
  c         text := quote_literal(p_cutoff) || '::timestamptz';
begin
  -- פעילות של ליד
  if _ret_col('leads','created_at') then lead_parts := array_append(lead_parts, ('l.created_at')::text); end if;
  if _ret_col('leads','follow_up')  then lead_parts := array_append(lead_parts, ('l.follow_up::timestamptz')::text); end if;
  if _ret_col('interactions','entity_id') and _ret_col('interactions','created_at') then
    lead_parts := array_append(lead_parts, ($s$(select max(i.created_at) from interactions i where i.entity_type = 'lead' and i.entity_id = l.id)$s$)::text);
  end if;
  if _ret_col('call_log','entity_id') and _ret_col('call_log','created_at') then
    lead_parts := array_append(lead_parts, ($s$(select max(k.created_at) from call_log k where k.entity_type = 'lead' and k.entity_id = l.id)$s$)::text);
  end if;
  if _ret_col('audit_log','row_id') and _ret_col('audit_log','at') then
    lead_parts := array_append(lead_parts, ($s$(select max(a.at) from audit_log a where a.table_name = 'leads' and a.row_id = l.id)$s$)::text);
  end if;

  -- זמן השיחה בניתוח שיחה
  if _ret_col('call_analysis','call_time') and _ret_col('call_analysis','created_at') then call_time := 'coalesce(ca.call_time, ca.created_at)';
  elsif _ret_col('call_analysis','call_time') then call_time := 'ca.call_time';
  elsif _ret_col('call_analysis','created_at') then call_time := 'ca.created_at';
  end if;
  if call_time is not null and _ret_col('call_analysis','lead_id') then
    lead_parts := array_append(lead_parts, (format('(select max(%s) from call_analysis ca where ca.lead_id = l.id)', call_time))::text);
  end if;

  -- פעילות של לקוח
  if _ret_col('customers','created_at') then cust_parts := array_append(cust_parts, ('cu.created_at')::text); end if;
  if _ret_col('ads','customer_id') and _ret_col('ads','created_at') then
    cust_parts := array_append(cust_parts, ('(select max(x.created_at) from ads x where x.customer_id = cu.id)')::text); end if;
  if _ret_col('charges','customer_id') and _ret_col('charges','created_at') then
    cust_parts := array_append(cust_parts, ('(select max(x.created_at) from charges x where x.customer_id = cu.id)')::text); end if;
  if _ret_col('documents','customer_id') and _ret_col('documents','created_at') then
    cust_parts := array_append(cust_parts, ('(select max(x.created_at) from documents x where x.customer_id = cu.id)')::text); end if;
  if _ret_col('payments','customer_id') and _ret_col('payments','created_at') then
    cust_parts := array_append(cust_parts, ('(select max(x.created_at) from payments x where x.customer_id = cu.id)')::text); end if;
  if _ret_col('contracts','customer_id') and _ret_col('contracts','created_at') then
    cust_parts := array_append(cust_parts, ('(select max(x.created_at) from contracts x where x.customer_id = cu.id)')::text); end if;
  if _ret_col('interactions','entity_id') and _ret_col('interactions','created_at') then
    cust_parts := array_append(cust_parts, ($s$(select max(i.created_at) from interactions i where i.entity_type = 'customer' and i.entity_id = cu.id)$s$)::text); end if;
  if _ret_col('call_log','entity_id') and _ret_col('call_log','created_at') then
    cust_parts := array_append(cust_parts, ($s$(select max(k.created_at) from call_log k where k.entity_type = 'customer' and k.entity_id = cu.id)$s$)::text); end if;
  if call_time is not null and _ret_col('call_analysis','customer_id') then
    cust_parts := array_append(cust_parts, (format('(select max(%s) from call_analysis ca where ca.customer_id = cu.id)', call_time))::text); end if;

  -- בלי שום סימן פעילות — לא מוחקים כלום (בטיחות)
  lead_act := case when array_length(lead_parts,1) > 0 then 'greatest(' || array_to_string(lead_parts, ', ') || ')' else 'null::timestamptz' end;
  cust_act := case when array_length(cust_parts,1) > 0 then 'greatest(' || array_to_string(cust_parts, ', ') || ')' else 'null::timestamptz' end;

  q := format($q$
    with lead_act as (
      select l.id, %1$s as last_activity
      from leads l
      where coalesce(l.status, '') <> 'won'
        and not exists (
          select 1 from customers cu
          where length(regexp_replace(coalesce(l.phone, ''), '\D', '', 'g')) >= 9
            and right(regexp_replace(coalesce(cu.phone, ''), '\D', '', 'g'), 9)
              = right(regexp_replace(coalesce(l.phone, ''), '\D', '', 'g'), 9))
    ),
    lead_del as (select id, last_activity from lead_act where last_activity < %3$s)
    select 'lead'::text as kind, id::bigint, last_activity from lead_del
  $q$, lead_act, cust_act, c);

  if to_regclass('public.call_analysis') is not null and call_time is not null then
    q := q || format($q$
    union all
    select 'call'::text, ca.id::bigint, %1$s
    from call_analysis ca
    where %1$s < %4$s
      %2$s
      %3$s
    $q$,
      call_time,
      case when _ret_col('call_analysis','lead_id') then
        format($s$and (ca.lead_id is null or exists (
             select 1 from leads l where l.id = ca.lead_id and coalesce(l.status,'') <> 'won' and %s < %s)
           or not exists (select 1 from leads l where l.id = ca.lead_id))$s$, lead_act, c) else '' end,
      case when _ret_col('call_analysis','customer_id') then
        format($s$and (ca.customer_id is null or exists (
             select 1 from customers cu where cu.id = ca.customer_id and %s < %s))$s$, cust_act, c) else '' end,
      c);
  end if;
  return q;
end
$fn$;

create or replace function public._ret_allowed()
returns boolean language sql stable security definer set search_path = public as $fn$
  select session_user <> 'authenticator'                               -- SQL Editor / cron
      or coalesce(current_setting('request.jwt.claims', true)::jsonb->>'role', '') = 'service_role'
      or public.emu_active_staff(array['admin'])
$fn$;

create or replace function public._ret_cutoff()
returns timestamptz language sql stable security definer set search_path = public as $fn$
  select now() - make_interval(months => greatest(1, coalesce(
    (select nullif(regexp_replace(value, '\D', '', 'g'), '')::int from settings where key = 'privacy_retention_months'), 6)))
$fn$;

create or replace function public.privacy_retention_preview()
returns table(item text, count bigint, oldest_activity timestamptz, newest_activity timestamptz)
language plpgsql stable security definer set search_path = public as $fn$
begin
  if not public._ret_allowed() then raise exception 'אין הרשאה — למנהל בלבד'; end if;
  return query execute format($q$
    select case kind when 'lead' then 'לידים שיימחקו' else 'ניתוחי שיחות שיימחקו' end,
           count(*), min(last_activity), max(last_activity)
    from (%s) t group by kind order by 1
  $q$, public._ret_candidates_sql(public._ret_cutoff()));
end
$fn$;

create or replace function public.privacy_retention_purge(p_confirm boolean default false)
returns table(item text, deleted bigint)
language plpgsql security definer set search_path = public as $fn$
declare
  v_calls bigint := 0;
  v_leads bigint := 0;
  v_skip  bigint := 0;
  v_n     bigint;
  r       record;
begin
  if not public._ret_allowed() then raise exception 'אין הרשאה — למנהל בלבד'; end if;
  if not coalesce(p_confirm, false) then
    raise exception 'כדי למחוק באמת: privacy_retention_purge(true). לתצוגה מקדימה: privacy_retention_preview()';
  end if;

  drop table if exists _ret_c;
  execute 'create temp table _ret_c as ' || public._ret_candidates_sql(public._ret_cutoff());

  -- 1. ניתוחי שיחות
  if to_regclass('public.call_analysis') is not null then
    delete from call_analysis ca using _ret_c t where t.kind = 'call' and ca.id = t.id;
    get diagnostics v_calls = row_count;
  end if;

  -- 2. לידים — כל ליד בנפרד, כדי שליד שמקושר למשהו אחר יידלג ולא יפיל את הכול
  for r in select id from _ret_c where kind = 'lead' loop
    begin
      if to_regclass('public.call_analysis') is not null and _ret_col('call_analysis','lead_id') then
        execute 'delete from call_analysis where lead_id = $1' using r.id;
        get diagnostics v_n = row_count; v_calls := v_calls + v_n;
      end if;
      if _ret_col('interactions','entity_id') then
        execute $s$delete from interactions where entity_type = 'lead' and entity_id = $1$s$ using r.id;
      end if;
      if _ret_col('call_log','entity_id') then
        -- רישומי החיוג נשארים לספירת הביצועים של הסוכנים, בלי המספר ובלי הקישור לליד
        execute $s$update call_log set target = null, entity_id = null where entity_type = 'lead' and entity_id = $1$s$ using r.id;
      end if;
      delete from leads where id = r.id;
      if to_regclass('public.audit_log') is not null then
        delete from audit_log where table_name = 'leads' and row_id = r.id;
      end if;
      v_leads := v_leads + 1;
    exception when foreign_key_violation then
      v_skip := v_skip + 1;   -- הליד מקושר לרשומה אחרת (למשל עסקה) — נשאר
    end;
  end loop;

  drop table if exists _ret_c;
  return query values ('ניתוחי שיחות שנמחקו', v_calls),
                      ('לידים שנמחקו', v_leads),
                      ('לידים שדולגו כי הם מקושרים לרשומה אחרת', v_skip);
end
$fn$;

revoke all on function public._ret_col(text, text)                from public, anon;
revoke all on function public._ret_candidates_sql(timestamptz)    from public, anon;
revoke all on function public._ret_allowed()                      from public, anon;
revoke all on function public._ret_cutoff()                       from public, anon;
revoke all on function public.privacy_retention_preview()         from public, anon;
revoke all on function public.privacy_retention_purge(boolean)    from public, anon;
grant execute on function public.privacy_retention_preview()      to authenticated, service_role;
grant execute on function public.privacy_retention_purge(boolean) to authenticated, service_role;

-- תצוגה מקדימה מיד אחרי ההרצה (לא מוחקת כלום)
select * from public.privacy_retention_preview();
