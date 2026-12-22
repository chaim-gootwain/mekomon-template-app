// ============================================================
// ad-files-cleanup — מחיקה אוטומטית של קבצי מודעות ומפרסמים פוטנציאליים ישנים (22.12.2026)
// ------------------------------------------------------------
// מה נמחק (רשימת המועמדים מגיעה מ-ad_files_retention_candidates, ראו
// migrations/2026-12-22_ad_files_retention.sql):
//   • קבצי מודעות שכל המודעות שלהם פורסמו לפני יותר מ-N ימים
//     (settings.ad_files_retention_days). שורת ad_files של הקובץ נמחקת גם היא.
//   • מפרסמים פוטנציאליים שנכנסו לרשימה לפני יותר מ-M ימים, שכבר הועברו
//     ללידים, או שהמערכת סיננה (settings.prospects_retention_days) — השורה והצילום. הליד נשאר.
//     מפרסם שסומן "לא רלוונטי" נשאר כרשומה קטנה, ורק הצילום שלו נמחק.
// לא נמחקים: מודעות קבועות, מודעות שעוד לא פורסמו או מ-N הימים האחרונים,
// ארכיון הגיליונות (ממנו נחתך הגזיר), תמונות מודעות לוח.
//
// הגדרה ריקה / 0 = כבוי. שתי ההגדרות כבויות כברירת מחדל.
//
// תזמון: פעם בחודש (חיים, 22.12.2026). המתזמן קורא ב-1 וב-2 לחודש
// (Authorization עם מפתח ה-anon + כותרת x-cron-secret עם CRON_SECRET),
// והפונקציה מוחקת רק ב-1 לחודש, או ב-2 לחודש כשה-1 חל בשבת.
// לא רץ בשבת (שישי 14:00 עד מוצאי שבת 21:00).
//
// מנהל מחובר:
//   {dry:true}                          כמה יימחק לפי ההגדרות, בלי למחוק
//   {dry:true, ad_days:30, prospect_days:30}  תצוגה מקדימה לפי ערכים אחרים
//   {run:true}                          מחיקה עכשיו לפי ההגדרות
// ============================================================
import { createClient } from 'https://esm.sh/@supabase/supabase-js@2';

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type, x-cron-secret',
  'Access-Control-Allow-Methods': 'POST, OPTIONS'
};
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } });
function timingSafeEqual(a, b) {
  const enc = new TextEncoder();
  const ab = enc.encode(String(a)), bb = enc.encode(String(b));
  let diff = ab.length ^ bb.length;
  const n = Math.max(ab.length, bb.length, 1);
  for (let i = 0; i < n; i++) diff |= (ab[i] ?? 0) ^ (bb[i] ?? 0);
  return diff === 0;
}
function shabbatNow() {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', weekday: 'short', hour: 'numeric', hour12: false }).formatToParts(new Date());
  const wd = (parts.find((p) => p.type === 'weekday')?.value || '').toLowerCase().slice(0, 3);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value) % 24;
  return (wd === 'fri' && hour >= 14) || (wd === 'sat' && hour < 21);
}
// האם היום תור המחיקה החודשית (תאריך ישראל): ה-1 לחודש שאינו שבת,
// או ה-2 לחודש כשהוא יום ראשון (כלומר ה-1 חל בשבת)
export function monthlyDue(day, dow) {
  return (day === 1 && dow !== 6) || (day === 2 && dow === 0);
}
function israelDayDow() {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', weekday: 'short', day: 'numeric' }).formatToParts(new Date());
  const wd = (parts.find((p) => p.type === 'weekday')?.value || '').toLowerCase().slice(0, 3);
  return { day: Number(parts.find((p) => p.type === 'day')?.value), dow: { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 }[wd] };
}
// '30' → 30; ריק / לא מספר / 0 / שלילי → 0 (כבוי)
export function days(v) {
  const n = Math.floor(Number(String(v ?? '').trim()));
  return Number.isFinite(n) && n > 0 ? Math.min(n, 3650) : 0;
}
export function summarize(rows) {
  const s = { ad_files: 0, ad_mb: 0, prospect_rows: 0, prospect_images: 0, prospect_mb: 0 };
  for (const r of rows || []) {
    const mb = Number(r.size_bytes || 0) / 1048576;
    if (r.kind === 'ad') { s.ad_files++; s.ad_mb += mb; }
    else if (r.kind === 'prospect_image') { s.prospect_images++; s.prospect_mb += mb; }
    else if (r.kind === 'prospect_row') s.prospect_rows++;
  }
  s.ad_mb = Math.round(s.ad_mb * 10) / 10;
  s.prospect_mb = Math.round(s.prospect_mb * 10) / 10;
  return s;
}
const PAGE = 1000;
const chunks = (arr, n) => { const out = []; for (let i = 0; i < arr.length; i += n) out.push(arr.slice(i, i + n)); return out; };

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const ANON = Deno.env.get('SUPABASE_ANON_KEY');
    const svc = createClient(SUPABASE_URL, SERVICE_ROLE);

    const CRON_SECRET = Deno.env.get('CRON_SECRET') || '';
    const isScheduledCall = !!CRON_SECRET && timingSafeEqual(req.headers.get('x-cron-secret') || '', CRON_SECRET);
    if (!isScheduledCall && req.headers.get('x-cron-secret')) {
      return json({ error: CRON_SECRET ? 'סוד התזמון לא תואם ל-CRON_SECRET של הפונקציה' : 'CRON_SECRET לא מוגדר בסודות הפונקציה' }, 401);
    }
    if (!isScheduledCall) {
      const caller = createClient(SUPABASE_URL, ANON, { global: { headers: { Authorization: req.headers.get('Authorization') || '' } } });
      const { data: { user }, error } = await caller.auth.getUser();
      if (error || !user) return json({ error: 'לא מזוהה' }, 401);
      const { data: prof } = await svc.from('profiles').select('role, active').eq('id', user.id).single();
      if (!prof || prof.role !== 'admin' || prof.active === false) return json({ error: 'אין הרשאה — נדרש מנהל' }, 403);
    }
    const body = await req.json().catch(() => ({}));
    // מנהל: ברירת המחדל היא תצוגה מקדימה; מחיקה רק עם run:true. מתזמן: מוחק.
    const dry = !isScheduledCall && body?.run !== true;

    const { data: sRows } = await svc.from('settings').select('key,value').in('key', ['ad_files_retention_days', 'prospects_retention_days']);
    const set = Object.fromEntries((sRows || []).map((r) => [r.key, r.value]));
    let adDays = days(set.ad_files_retention_days);
    let proDays = days(set.prospects_retention_days);
    if (dry && body?.ad_days !== undefined) adDays = days(body.ad_days);
    if (dry && body?.prospect_days !== undefined) proDays = days(body.prospect_days);

    if (!adDays && !proDays) return json({ ok: true, off: true, ad_days: 0, prospect_days: 0 });
    if (!dry && shabbatNow()) return json({ ok: true, skipped: 'shabbat' });
    if (isScheduledCall) {
      const { day, dow } = israelDayDow();
      if (!monthlyDue(day, dow)) return json({ ok: true, skipped: 'not_due' });
    }

    // השרת מחזיר עד 1000 שורות בקריאה — שולפים בעמודים, בסדר קבוע
    const rows = [];
    for (let from = 0; ; from += PAGE) {
      const { data: cand, error: cErr } = await svc.rpc('ad_files_retention_candidates', { p_ad_days: adDays, p_prospect_days: proDays })
        .order('kind').order('path').range(from, from + PAGE - 1);
      if (cErr) return json({ error: 'שליפת הרשימה נכשלה: ' + cErr.message }, 500);
      rows.push(...(cand || []));
      if (!cand || cand.length < PAGE) break;
    }
    const summary = summarize(rows);
    if (dry) return json({ ok: true, dry: true, ad_days: adDays, prospect_days: proDays, ...summary });

    // 1. הקבצים באחסון (דרך Storage API — כך הקובץ נמחק באמת)
    const paths = rows.filter((r) => r.kind === 'ad' || r.kind === 'prospect_image').map((r) => r.path);
    const removed = new Set();
    const errors = [];
    for (const part of chunks(paths, 100)) {
      const { data, error } = await svc.storage.from('ad-files').remove(part);
      if (error) { errors.push(error.message); continue; }
      (data || []).forEach((o) => removed.add(o.name));
    }
    // 2. שורות ad_files של קבצים שנמחקו — כדי שלא יופיעו בכרטיס המודעה
    const adPaths = rows.filter((r) => r.kind === 'ad' && removed.has(r.path)).map((r) => r.path);
    let adRows = 0;
    for (const part of chunks(adPaths, 200)) {
      const { data, error } = await svc.from('ad_files').delete().in('storage_path', part).select('id');
      if (error) errors.push(error.message); else adRows += (data || []).length;
    }
    // 3. "לא רלוונטי" נשאר בלי צילום — מנקים את הקישור לצילום שנמחק
    const proImgs = rows.filter((r) => r.kind === 'prospect_image' && removed.has(r.path)).map((r) => r.path);
    for (const part of chunks(proImgs, 200)) {
      const { error } = await svc.from('prospects').update({ image_path: null }).in('image_path', part);
      if (error) errors.push(error.message);
    }
    // 4. מפרסמים פוטנציאליים (הליד שנוצר מהם לא נוגעים בו)
    const proIds = rows.filter((r) => r.kind === 'prospect_row').map((r) => Number(r.path)).filter(Number.isFinite);
    let proRows = 0;
    for (const part of chunks(proIds, 200)) {
      const { data, error } = await svc.from('prospects').delete().in('id', part).select('id');
      if (error) errors.push(error.message); else proRows += (data || []).length;
    }

    return json({
      ok: errors.length === 0, ad_days: adDays, prospect_days: proDays, ...summary,
      removed_files: removed.size, deleted_ad_file_rows: adRows, deleted_prospects: proRows,
      errors: errors.slice(0, 5)
    }, errors.length ? 207 : 200);
  } catch (e) {
    return json({ error: String(e?.message || e) }, 500);
  }
});
