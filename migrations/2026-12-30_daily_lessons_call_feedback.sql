-- ============================================================
-- מיגרציה: שיעור הבוקר לסוכני מכירות + משוב הנציגה אחרי שיחה
-- ------------------------------------------------------------
-- daily_lessons  — שיעורים קצרים שמוצגים לסוכן מכירות פעם ביום, לפי seq.
--                  התוכן הוא של כל מופע (מוזן במופע עצמו, לא בתבנית).
-- call_feedback  — 3 שאלות שהנציגה עונה על עצמה אחרי שיחה מנותחת
--                  (call_analysis): איך הרגישה 1–10, האם הבינה את A ו-B,
--                  ודבר אחד לשפר.
--
-- שני הפיצ'רים כבויים עד שמדליקים במופע:
--   insert into public.settings(key,value) values ('daily_lesson_enabled','1')
--     on conflict (key) do update set value = excluded.value;
--   insert into public.settings(key,value) values ('call_feedback_enabled','1')
--     on conflict (key) do update set value = excluded.value;
--   (ואופציונלי daily_lesson_start = 'YYYY-MM-DD', יום השיעור הראשון)
--
-- רק מוסיף, לא מוחק. בטוח להרצה חוזרת (idempotent). להריץ בכל מופע.
-- ============================================================

create table if not exists public.daily_lessons (
  id          bigserial primary key,
  seq         int not null,
  title       text not null,
  body        text not null,
  active      boolean not null default true,
  created_at  timestamptz not null default now()
);
create unique index if not exists daily_lessons_seq_uq on public.daily_lessons (seq);

alter table public.daily_lessons enable row level security;
drop policy if exists daily_lessons_read on public.daily_lessons;
create policy daily_lessons_read on public.daily_lessons
  for select to authenticated
  using (public.my_role() in ('admin', 'sales'));
drop policy if exists daily_lessons_admin on public.daily_lessons;
create policy daily_lessons_admin on public.daily_lessons
  for all to authenticated
  using (public.my_role() = 'admin')
  with check (public.my_role() = 'admin');
grant select, insert, update, delete on public.daily_lessons to authenticated;
grant all on public.daily_lessons to service_role;
grant usage, select on sequence public.daily_lessons_id_seq to authenticated, service_role;

-- call_analysis_id באותו טיפוס כמו call_analysis.id
do $$
declare t text;
begin
  if not exists (select 1 from information_schema.tables
                 where table_schema = 'public' and table_name = 'call_feedback') then
    select data_type into t from information_schema.columns
      where table_schema = 'public' and table_name = 'call_analysis' and column_name = 'id';
    execute format($f$
      create table public.call_feedback (
        id                bigserial primary key,
        call_analysis_id  %s not null,
        profile_id        uuid not null default auth.uid(),
        feeling           int not null check (feeling between 1 and 10),
        understood_ab     text not null check (understood_ab in ('כן', 'חלקית', 'לא')),
        one_thing         text not null check (length(one_thing) <= 300),
        created_at        timestamptz not null default now()
      )$f$, case when t in ('bigint', 'integer') then t when t is null then 'bigint' else 'uuid' end);
  end if;
end $$;
create unique index if not exists call_feedback_call_profile_uq
  on public.call_feedback (call_analysis_id, profile_id);

alter table public.call_feedback enable row level security;
-- הנציגה כותבת ורואה את המשוב של עצמה; המנהל רואה הכל
drop policy if exists call_feedback_own on public.call_feedback;
create policy call_feedback_own on public.call_feedback
  for select to authenticated
  using (profile_id = auth.uid() or public.my_role() = 'admin');
drop policy if exists call_feedback_insert on public.call_feedback;
create policy call_feedback_insert on public.call_feedback
  for insert to authenticated
  with check (profile_id = auth.uid() and public.my_role() in ('admin', 'sales'));
drop policy if exists call_feedback_admin on public.call_feedback;
create policy call_feedback_admin on public.call_feedback
  for all to authenticated
  using (public.my_role() = 'admin')
  with check (public.my_role() = 'admin');
grant select, insert on public.call_feedback to authenticated;
grant update, delete on public.call_feedback to authenticated;
grant all on public.call_feedback to service_role;
grant usage, select on sequence public.call_feedback_id_seq to authenticated, service_role;

-- כמו בשאר הטבלאות (2026-12-22_staff_only_rls.sql): רק צוות פעיל
do $$
declare t text;
begin
  if exists (select 1 from pg_proc p join pg_namespace n on n.oid = p.pronamespace
             where n.nspname = 'public' and p.proname = 'emu_is_staff') then
    foreach t in array array['daily_lessons', 'call_feedback'] loop
      execute format('drop policy if exists zz_staff_only on public.%I', t);
      execute format($p$create policy zz_staff_only on public.%I
        as restrictive for all to authenticated
        using ( public.emu_is_staff() )
        with check ( public.emu_is_staff() )$p$, t);
    end loop;
  end if;
end $$;
