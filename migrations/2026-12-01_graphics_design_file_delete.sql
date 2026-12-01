-- 2026-12-01_graphics_design_file_delete.sql
-- ------------------------------------------------------------------------------
-- הגרפיקאית יכולה להחליף / להסיר קובץ עיצוב שגוי בכרטיס המודעה.
--
-- 1. public.ad_files: מחיקת שורות מסוג 'design' בלבד (לא קבצי מקור של הלקוח).
--    מדיניות נוספת (permissive) — לא נוגעת ב-ad_files_staff_delete של admin/sales.
-- 2. storage.objects: מחיקת קובץ בדלי ad-files רק אם היא זו שהעלתה אותו
--    (owner = המשתמש). קובץ משותף שהעלה מישהו אחר נשאר באחסון.
--
-- בטוח להרצה חוזרת (idempotent).
-- ------------------------------------------------------------------------------

drop policy if exists "ad_files_graphics_design_delete" on public.ad_files;
create policy "ad_files_graphics_design_delete" on public.ad_files
  for delete to authenticated
  using (kind = 'design' and public.emu_active_staff(array['graphics']));

drop policy if exists "files_delete_graphics_own" on storage.objects;
create policy "files_delete_graphics_own" on storage.objects
  for delete to authenticated
  using (bucket_id = 'ad-files'
    and owner = auth.uid()
    and public.emu_active_staff(array['graphics']));

grant delete on public.ad_files to authenticated;
