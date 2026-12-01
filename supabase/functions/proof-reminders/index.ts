// ============================================================
// proof-reminders — תזכורות ללקוח לאשר פרוף (01.12.2026)
// ------------------------------------------------------------
// רץ פעם בשעה (Dashboard → Integrations → Cron, כמו committee-digest:
// Authorization עם מפתח ה-anon + כותרת x-cron-secret עם CRON_SECRET).
// לכל מודעה בסטטוס proof שהלקוח עוד לא אישר:
//   • רגיל: תזכורת 1 אחרי 24 שעות מהפרוף, תזכורת 2 אחרי 48 שעות — ואז עוצר.
//   • אחרי שדדליין הגיליון עבר — לא שולח יותר.
//   • דדליין קרוב (דדליין המודעות של הגיליון בתוך 24 שעות): תזכורת כל
//     שעתיים, עד שהלקוח מאשר או עד שהדדליין עובר.
// שעות שקטות (שעון ישראל): לא שולח בין 22:00 ל-08:00, ולא משישי 14:00
// עד מוצאי שבת (שבת עד 21:00). ריצה בשעה שקטה פשוט מדלגת.
// כיבוי: settings.proof_reminders_enabled = '0'.
// קישור האישור נבנה מ-settings.app_base_url (נשמר אוטומטית בכניסת מנהל).
// body {dry:true} מנהל מחובר — מחזיר מה היה נשלח, בלי לשלוח.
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
const esc = (v) => String(v ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);

function israelNow() {
  const parts = new Intl.DateTimeFormat('en-US', { timeZone: 'Asia/Jerusalem', weekday: 'short', hour: 'numeric', hour12: false }).formatToParts(new Date());
  const wd = (parts.find((p) => p.type === 'weekday')?.value || '').toLowerCase().slice(0, 3);
  const hour = Number(parts.find((p) => p.type === 'hour')?.value) % 24;
  return { day: { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 }[wd], hour };
}
// לילה 22:00–08:00, שישי מ-14:00, שבת עד 21:00
function quietNow() {
  const { day, hour } = israelNow();
  if (hour >= 22 || hour < 8) return 'night';
  if (day === 5 && hour >= 14) return 'shabbat';
  if (day === 6 && hour < 21) return 'shabbat';
  return '';
}

const H = 3600 * 1000;

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors });
  try {
    const SUPABASE_URL = Deno.env.get('SUPABASE_URL');
    const SERVICE_ROLE = Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');
    const ANON = Deno.env.get('SUPABASE_ANON_KEY');
    const svc = createClient(SUPABASE_URL, SERVICE_ROLE);

    const CRON_SECRET = Deno.env.get('CRON_SECRET') || '';
    const isScheduledCall = !!CRON_SECRET && timingSafeEqual(req.headers.get('x-cron-secret') || '', CRON_SECRET);
    if (!isScheduledCall) {
      const caller = createClient(SUPABASE_URL, ANON, { global: { headers: { Authorization: req.headers.get('Authorization') || '' } } });
      const { data: { user }, error } = await caller.auth.getUser();
      if (error || !user) return json({ error: 'לא מזוהה' }, 401);
      const { data: prof } = await svc.from('profiles').select('role, active').eq('id', user.id).single();
      if (!prof || prof.role !== 'admin' || prof.active === false) return json({ error: 'אין הרשאה — נדרש מנהל' }, 403);
    }
    const body = await req.json().catch(() => ({}));
    const dry = body?.dry === true && !isScheduledCall;

    const { data: sRows } = await svc.from('settings').select('key,value').in('key', ['proof_reminders_enabled', 'app_base_url']);
    const st = {}; (sRows || []).forEach((r) => st[r.key] = r.value);
    if (st.proof_reminders_enabled === '0') return json({ ok: true, skipped: 'disabled' });
    const quiet = quietNow();
    if (quiet && !dry) return json({ ok: true, skipped: quiet });
    const base = String(st.app_base_url || '').replace(/\/$/, '');
    if (!/^https:\/\//.test(base)) return json({ ok: false, error: 'חסר app_base_url — יש להיכנס פעם אחת כמנהל' });

    const { data: ads, error: aErr } = await svc.from('ads')
      .select('id,title,customer_id,issue_id,proof_token,proof_round,proof_ready_at,created_at,proof_reminders_sent,proof_last_reminder_at')
      .eq('status', 'proof').is('proof_cust_at', null);
    if (aErr) return json({ ok: false, error: aErr.message }, 500);
    if (!ads?.length) return json({ ok: true, due: 0 });

    const issIds = [...new Set(ads.map((a) => a.issue_id).filter(Boolean))];
    const custIds = [...new Set(ads.map((a) => a.customer_id).filter(Boolean))];
    const [{ data: iss }, { data: custs }] = await Promise.all([
      issIds.length ? svc.from('issues').select('id,issue_number,ads_deadline').in('id', issIds) : { data: [] },
      custIds.length ? svc.from('customers').select('id,name,email').in('id', custIds) : { data: [] },
    ]);
    const issM = {}; (iss || []).forEach((i) => issM[i.id] = i);
    const custM = {}; (custs || []).forEach((c) => custM[c.id] = c);

    const now = Date.now(), due = [];
    for (const a of ads) {
      const sentN = Number(a.proof_reminders_sent) || 0;
      // לפרוף שנשלח לפני המיגרציה אין proof_ready_at — נופלים לתאריך יצירת המודעה (ל-ads אין updated_at)
      const readyAt = Date.parse(a.proof_ready_at || a.created_at) || now;
      const lastAt = a.proof_last_reminder_at ? Date.parse(a.proof_last_reminder_at) : 0;
      const dl = issM[a.issue_id]?.ads_deadline ? Date.parse(issM[a.issue_id].ads_deadline) : NaN;
      const nearDl = Number.isFinite(dl) && dl > now && dl - now <= 24 * H;
      if (Number.isFinite(dl) && dl <= now) continue; // הדדליין עבר — אין טעם להזכיר
      let reason = '';
      if (nearDl) { if (now - Math.max(lastAt, readyAt) >= 115 * 60 * 1000) reason = 'deadline'; }
      else if (sentN === 0 && now - readyAt >= 24 * H) reason = '24h';
      else if (sentN === 1 && now - readyAt >= 48 * H && now - lastAt >= 20 * H) reason = '48h';
      if (reason) due.push({ a, reason, dl });
    }
    if (dry) return json({ ok: true, dry: true, due: due.map((d) => ({ id: d.a.id, title: d.a.title, reason: d.reason, email: custM[d.a.customer_id]?.email || null })) });

    let sent = 0; const errors = [];
    for (const { a, reason, dl } of due) {
      const cust = custM[a.customer_id];
      const stamp = { proof_reminders_sent: (Number(a.proof_reminders_sent) || 0) + 1, proof_last_reminder_at: new Date().toISOString() };
      if (!cust?.email) {
        // אין מייל — לא נשלח, אבל נרשם כדי לא לנסות כל שעה; הסוכן רואה התראה בפעמון
        await svc.from('ads').update(stamp).eq('id', a.id);
        await svc.from('interactions').insert({ entity_type: 'ad', entity_id: a.id, content: '⚠️ תזכורת אישור פרוף לא נשלחה — ללקוח אין מייל' });
        errors.push({ id: a.id, error: 'no-email' }); continue;
      }
      // תמונת העיצוב האחרונה — קישור חתום לשבוע
      let img = '';
      const { data: f } = await svc.from('ad_files').select('storage_path').eq('ad_id', a.id).eq('kind', 'design').order('created_at', { ascending: false }).limit(1);
      if (f?.[0]) { const s = await svc.storage.from('ad-files').createSignedUrl(f[0].storage_path, 7 * 24 * 3600); img = s.data?.signedUrl || ''; }
      const url = base + '/approve/?t=' + a.proof_token;
      const issNo = issM[a.issue_id]?.issue_number;
      const urgent = reason === 'deadline';
      const dlTxt = urgent ? new Date(dl).toLocaleString('he-IL', { timeZone: 'Asia/Jerusalem', weekday: 'long', hour: '2-digit', minute: '2-digit' }) : '';
      const subject = urgent ? 'תזכורת דחופה: אישור עיצוב המודעה — @@PAPER_NAME@@' : 'תזכורת: אישור עיצוב המודעה — @@PAPER_NAME@@';
      const lead = urgent
        ? `העיצוב של המודעה שלך${issNo ? ' לגיליון ' + issNo : ''} עדיין ממתין לאישור, וסגירת הגיליון מתקרבת (${dlTxt}). בלי אישור לא נוכל להכניס את המודעה לגיליון.`
        : `העיצוב של המודעה שלך${issNo ? ' לגיליון ' + issNo : ''} עדיין ממתין לאישור. נשמח שתעבור/י עליו ותאשר/י, או תבקש/י תיקון.`;
      const text = `שלום ${cust.name || ''},\n\n${lead}\n\nלצפייה ואישור: ${url}\n\nתודה,\n@@PAPER_NAME@@`;
      const html = `<div dir="rtl" style="font-family:Arial,Heebo,sans-serif;max-width:480px;margin:0 auto;color:#1c2438">
<p>שלום ${esc(cust.name || '')},</p><p>${esc(lead)}</p>
${img ? `<img src="${img}" alt="עיצוב המודעה" style="max-width:100%;border:1px solid #dfe2f0;border-radius:8px;margin:12px 0">` : ''}
<p style="text-align:center;margin:22px 0"><a href="${url}" style="background:#1e7e34;color:#fff;text-decoration:none;padding:14px 28px;border-radius:8px;font-weight:700;display:inline-block">✓ לצפייה ואישור העיצוב</a></p>
<p style="font-size:.8rem;color:#64748b">אם הכפתור לא עובד, אפשר להעתיק את הקישור: ${url}</p></div>`;
      const res = await fetch(SUPABASE_URL + '/functions/v1/send-email', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer ' + SERVICE_ROLE, apikey: SERVICE_ROLE },
        body: JSON.stringify({ to: cust.email, subject, body: text, html, customer_id: cust.id })
      });
      const out = await res.json().catch(() => ({}));
      if (out?.ok) {
        sent++;
        await svc.from('ads').update(stamp).eq('id', a.id);
        await svc.from('interactions').insert({ entity_type: 'ad', entity_id: a.id, content: `📧 נשלחה תזכורת ${urgent ? 'דחופה ' : ''}לאישור הפרוף ל-${cust.email}` });
      } else errors.push({ id: a.id, error: out?.detail || out?.error || 'http ' + res.status });
    }
    return json({ ok: true, due: due.length, sent, errors });
  } catch (e) {
    return json({ ok: false, error: String(e?.message || e) }, 500);
  }
});
